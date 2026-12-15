import { createAuthorizer } from "./access";
import { Hono, type Context } from "hono";
import type { Env } from "./env";
import { RoomDO, type TicketClaims } from "./room";
export { RoomDO };
import { signJWT, verifyJWTAny, randomToken, sha256Hex, encrypt, decryptAny, hmacSha256Hex, timingSafeEqual } from "./crypto";
import { decideOrg, decideRepo, refineDenied, validOwner, validRepo, type RoomGrant } from "./authz";
import { deviceStart, devicePoll, gh, refreshGithubToken } from "./github";
import { PROTOCOL_VERSION } from "./protocol";
import { TokenBucket, mergeRoster, shapeProfile, IMAGE_ID } from "./engine";
import { LIMITS } from "./protocol";
import { eventToMessage } from "./ghevents";

const ACCESS_TTL = 30 * 60;
const REFRESH_TTL_MS = 30 * 24 * 3600_000;
const TICKET_TTL = 60;

type AccessClaims = { typ: "access"; sub: string; login: string; avatar: string; fid: string };
const app = new Hono<{ Bindings: Env; Variables: { user: AccessClaims } }>();

// ---- best-effort per-isolate IP limiter (the real limits for sockets live in the room) --------
const ipBuckets = new Map<string, TokenBucket>();
function ipLimit(c: Context, name: string, cap: number, perMin: number): Response | null {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const key = `${name}:${ip}`;
  let b = ipBuckets.get(key);
  if (!b) { if (ipBuckets.size > 5000) ipBuckets.clear(); b = new TokenBucket(cap, perMin / 60, Date.now()); ipBuckets.set(key, b); }
  const wait = b.take(Date.now());
  return wait ? c.json({ error: "rate_limited", retry_after_ms: wait }, 429, { "Retry-After": String(Math.ceil(wait / 1000)) }) : null;
}

// Cross-instance limiter for unauthenticated endpoints: a fixed one-minute window per (name, ip) counted in D1,
// so an attacker spreading requests over many Worker instances still hits one shared counter.
async function globalLimit(c: Context, name: string, perMin: number): Promise<Response | null> {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const win = Math.floor(Date.now() / 60_000);
  try {
    const row = await c.env.DB.prepare(
      `INSERT INTO rate_limits (k, win, n) VALUES (?, ?, 1)
       ON CONFLICT(k) DO UPDATE SET n = CASE WHEN win = excluded.win THEN n + 1 ELSE 1 END, win = excluded.win
       RETURNING n`).bind(`${name}:${ip}`, win).first() as { n: number } | null;
    if (Math.random() < 0.01) await c.env.DB.prepare(`DELETE FROM rate_limits WHERE win < ?`).bind(win - 5).run();
    if (row && row.n > perMin) return c.json({ error: "rate_limited", retry_after_ms: 60_000 }, 429, { "Retry-After": "60" });
  } catch { /* table missing or D1 hiccup: fall back to the per-instance limiter only */ }
  return null;
}

app.get("/health", (c) => c.json({ ok: true, v: PROTOCOL_VERSION }));

// ---- sessions -----------------------------------------------------------------------------
async function newSession(env: Env, user: { id: string; login: string; avatar: string }, familyId = crypto.randomUUID()) {
  const refresh = randomToken(32);
  await env.DB.prepare(`INSERT INTO sessions (id, family_id, user_id, refresh_hash, expires_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), familyId, user.id, await sha256Hex(refresh), Date.now() + REFRESH_TTL_MS).run();
  const access = await signJWT({ typ: "access", sub: user.id, login: user.login, avatar: user.avatar, fid: familyId }, env.JWT_SECRET, ACCESS_TTL);
  return { access, refresh, expires_in: ACCESS_TTL, user: { user_id: user.id, login: user.login, avatar: user.avatar } };
}
async function upsertUser(env: Env, u: { id: string; login: string; avatar: string }) {
  await env.DB.prepare(`INSERT INTO users (user_id, login, avatar, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, avatar = excluded.avatar`).bind(u.id, u.login, u.avatar, Date.now()).run();
}
async function revokeFamily(env: Env, familyId: string) {
  await env.DB.prepare(`DELETE FROM sessions WHERE family_id = ?`).bind(familyId).run();
}

async function requireUser(c: Context<any>, next: () => Promise<void>) {
  const h = c.req.header("Authorization") ?? "";
  const claims = h.startsWith("Bearer ") ? await verifyJWTAny<AccessClaims>(h.slice(7), jwtSecrets(c.env)) : null;
  if (!claims || claims.typ !== "access") return c.json({ error: "unauthorized" }, 401);
  c.set("user", claims);
  await next();
}

const isLoopbackHost = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
const isDev = (env: Env, userId: string) => env.DEV_AUTH === "1" && userId.startsWith("dev:");

// ---- GitHub tokens at rest ---------------------------------------------------------------
async function storeGithubToken(env: Env, userId: string, t: { access_token: string; refresh_token?: string; expires_in?: number }) {
  await env.DB.prepare(`INSERT INTO github_tokens (user_id, access_enc, refresh_enc, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET access_enc = excluded.access_enc, refresh_enc = excluded.refresh_enc, expires_at = excluded.expires_at`)
    .bind(userId, await encrypt(t.access_token, env.TOKEN_ENC_KEY), t.refresh_token ? await encrypt(t.refresh_token, env.TOKEN_ENC_KEY) : null,
      t.expires_in ? Date.now() + t.expires_in * 1000 : null).run();
}
const jwtSecrets = (env: Env) => [env.JWT_SECRET, env.JWT_SECRET_PREV];
const encKeys = (env: Env) => [env.TOKEN_ENC_KEY, env.TOKEN_ENC_KEY_PREV];
/** A usable GitHub user token, refreshing it if (nearly) expired. null = user must sign in again. */
async function githubTokenFor(env: Env, userId: string): Promise<string | null> {
  const row = await env.DB.prepare(`SELECT * FROM github_tokens WHERE user_id = ?`).bind(userId).first<any>();
  if (!row) return null;
  if (!row.expires_at || row.expires_at - Date.now() > 60_000) {
    const at = await decryptAny(row.access_enc, encKeys(env));
    if (!at) return null;
    if (at.keyIndex > 0) {                                        // encrypted with the previous key: move it to the current one
      const rt0 = row.refresh_enc ? await decryptAny(row.refresh_enc, encKeys(env)) : null;
      await storeGithubToken(env, userId, { access_token: at.plain, refresh_token: rt0?.plain, expires_in: row.expires_at ? Math.max(1, Math.round((row.expires_at - Date.now()) / 1000)) : undefined });
    }
    return at.plain;
  }
  if (!row.refresh_enc || !env.GH_CLIENT_ID || !env.GH_CLIENT_SECRET) return null;
  const rt = (await decryptAny(row.refresh_enc, encKeys(env)))?.plain ?? null;
  if (!rt) return null;
  const r = await refreshGithubToken(env.GH_CLIENT_ID, env.GH_CLIENT_SECRET, rt);
  if (!r.access_token) { await env.DB.prepare(`DELETE FROM github_tokens WHERE user_id = ?`).bind(userId).run(); return null; }
  await storeGithubToken(env, userId, r);
  return r.access_token;
}

// ---- auth routes -------------------------------------------------------------------------
app.post("/auth/device/start", async (c) => {
  const lim = ipLimit(c, "dstart", 10, 10) ?? await globalLimit(c, "dstart", 20); if (lim) return lim;
  if (!c.env.GH_CLIENT_ID) return c.json({ error: "not_configured" }, 501);
  const failWith = (e: unknown) => ({ error: "fetch_failed", error_description: String((e as Error)?.message ?? e) });   // the request itself failed (network), not a GitHub answer
  let r = await deviceStart(c.env.GH_CLIENT_ID).catch(failWith);
  if (!r?.device_code) r = await deviceStart(c.env.GH_CLIENT_ID).catch(failWith);   // GitHub answers an anonymous request from a shared address with an error now and then: one retry
  if (!r?.device_code) { console.warn("device_start_failed", String(r?.error ?? "no_error_field"), JSON.stringify(r ?? null).slice(0, 200)); return c.json({ error: "github_error" }, 502); }   // the logged answer has no device_code in it
  return c.json({ device_code: r.device_code, user_code: r.user_code, verification_uri: r.verification_uri, expires_in: r.expires_in, interval: r.interval });
});

app.post("/auth/device/poll", async (c) => {
  const lim = ipLimit(c, "dpoll", 30, 60) ?? await globalLimit(c, "dpoll", 60); if (lim) return lim;
  if (!c.env.GH_CLIENT_ID) return c.json({ error: "not_configured" }, 501);
  const { device_code } = await c.req.json<{ device_code?: string }>().catch(() => ({} as any));
  if (typeof device_code !== "string" || device_code.length > 200) return c.json({ error: "invalid_request" }, 400);
  const r = await devicePoll(c.env.GH_CLIENT_ID, device_code);
  if (r.error === "authorization_pending") return c.json({ status: "pending" });
  if (r.error === "slow_down") return c.json({ status: "pending", slow_down: true, interval: r.interval });
  if (r.error || !r.access_token) return c.json({ status: "failed", error: r.error ?? "github_error" }, 400);
  const u = await gh("/user", r.access_token);
  if (u.status !== 200 || !u.body?.id) return c.json({ status: "failed", error: "github_error" }, 502);
  const user = { id: String(u.body.id), login: String(u.body.login), avatar: String(u.body.avatar_url ?? "") };
  await upsertUser(c.env, user);
  await storeGithubToken(c.env, user.id, r);
  return c.json({ status: "ok", ...(await newSession(c.env, user)) });
});

app.post("/auth/dev/login", async (c) => {
  // Two locks: the setting AND a loopback request. A DEV_AUTH=1 left on a deployed Worker must not let anyone sign in as anyone.
  if (c.env.DEV_AUTH !== "1" || !isLoopbackHost(new URL(c.req.url).hostname)) return c.json({ error: "not_found" }, 404);
  const { login } = await c.req.json<{ login?: string }>().catch(() => ({} as any));
  if (!validOwner(login)) return c.json({ error: "invalid_request" }, 400);
  const user = { id: `dev:${login.toLowerCase()}`, login, avatar: "" };
  await upsertUser(c.env, user);
  return c.json(await newSession(c.env, user));
});

app.post("/auth/refresh", async (c) => {
  const lim = ipLimit(c, "refresh", 30, 30) ?? await globalLimit(c, "refresh", 60); if (lim) return lim;
  const { refresh } = await c.req.json<{ refresh?: string }>().catch(() => ({} as any));
  if (typeof refresh !== "string" || refresh.length > 200) return c.json({ error: "unauthorized" }, 401);
  const row = await c.env.DB.prepare(`SELECT * FROM sessions WHERE refresh_hash = ?`).bind(await sha256Hex(refresh)).first<any>();
  if (!row || row.expires_at < Date.now()) return c.json({ error: "unauthorized" }, 401);
  if (row.used) { await revokeFamily(c.env, row.family_id); return c.json({ error: "unauthorized" }, 401); } // replay → kill the family
  const user = await c.env.DB.prepare(`SELECT * FROM users WHERE user_id = ?`).bind(row.user_id).first<any>();
  if (!user) return c.json({ error: "unauthorized" }, 401);
  if (!isDev(c.env, user.user_id)) {
    const tok = await githubTokenFor(c.env, user.user_id);
    const ok = tok ? (await gh("/user", tok)).status === 200 : false;
    if (!ok) { await revokeFamily(c.env, row.family_id); return c.json({ error: "unauthorized" }, 401); }
  }
  await c.env.DB.prepare(`UPDATE sessions SET used = 1 WHERE id = ?`).bind(row.id).run();
  return c.json(await newSession(c.env, { id: user.user_id, login: user.login, avatar: user.avatar }, row.family_id));
});

app.post("/auth/logout", requireUser, async (c) => {
  const u = c.get("user");
  await revokeFamily(c.env, u.fid);
  await c.env.DB.prepare(`DELETE FROM github_tokens WHERE user_id = ?`).bind(u.sub).run();
  return c.json({ ok: true });
});

app.delete("/me", requireUser, async (c) => {
  const u = c.get("user");
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(u.sub),
    c.env.DB.prepare(`DELETE FROM github_tokens WHERE user_id = ?`).bind(u.sub),
    c.env.DB.prepare(`DELETE FROM users WHERE user_id = ?`).bind(u.sub),
  ]);
  return c.json({ ok: true });
});

// ---- room tickets ------------------------------------------------------------------------
const authorizer = (env: Env) => createAuthorizer({ gh, tokenFor: (id) => githubTokenFor(env, id), now: Date.now, minPublic: env.PUBLIC_REPO_MIN_PERMISSION });
// One authorizer per isolate keeps its short cache; rebuilt only if the env object identity changes (never in practice).
let cachedAuth: { env: Env; fn: ReturnType<typeof createAuthorizer> } | null = null;

async function authorize(env: Env, userId: string, kind: string, owner: string, repo?: string, opts: { fresh?: boolean } = {}): Promise<RoomGrant> {
  if (isDev(env, userId)) {
    const display = kind === "org" ? owner : `${owner}/${repo}`;
    return { ok: true, roomId: `${kind}:dev-${display.toLowerCase()}`, kind: kind as "repo" | "org", owner, repo, display, mod: userId.startsWith("dev:mod") };   // dev only: logins starting with "mod" are moderators
  }
  if (!cachedAuth || cachedAuth.env !== env) cachedAuth = { env, fn: authorizer(env) };
  return cachedAuth.fn(userId, kind as "repo" | "org", owner, repo, opts);
}

app.post("/rooms/ticket", requireUser, async (c) => {
  const u = c.get("user");
  const lim = ipLimit(c, `ticket:${u.sub}`, 30, 30); if (lim) return lim;
  const b = await c.req.json<{ kind?: string; owner?: string; repo?: string }>().catch(() => ({} as any));
  if ((b.kind !== "repo" && b.kind !== "org") || !validOwner(b.owner) || (b.kind === "repo" && !validRepo(b.repo))) return c.json({ error: "invalid_frame" }, 400);
  const grant = await authorize(c.env, u.sub, b.kind, b.owner, b.repo, { fresh: true });
  if (!grant.ok) {
    const body: Record<string, unknown> = { error: grant.code };
    if (grant.code === "app_not_installed" && c.env.GH_APP_INSTALL_URL) body.install_url = c.env.GH_APP_INSTALL_URL;
    return c.json(body, grant.code === "token_expired" ? 401 : 403);
  }
  if (!grant.mod) {                       // a moderator removed this person from the room (moderators themselves cannot be removed)
    const blocked = await roomStub(c.env, grant.roomId).fetch(new Request(`https://room/blocked?uid=${encodeURIComponent(u.sub)}`)).then((r) => r.json<{ banned?: boolean }>()).catch(() => ({} as { banned?: boolean }));
    if (blocked.banned) return c.json({ error: "removed" }, 403);
  }
  const claims = { typ: "ticket", jti: crypto.randomUUID(), sub: u.sub, login: u.login, avatar: u.avatar, room_id: grant.roomId,
    kind: grant.kind, owner: grant.owner, repo: grant.repo, auth_at: Date.now(), mod: grant.mod };
  const ticket = await signJWT(claims, c.env.JWT_SECRET, TICKET_TTL);
  const wsUrl = new URL("/ws", c.req.url); wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
  return c.json({ ticket, ws_url: wsUrl.toString(), room: { id: grant.roomId, kind: grant.kind, owner: grant.owner, repo: grant.repo, display: grant.display } });
});

// ---- roster: GitHub team + who has joined, with online/offline ---------------------------
const rosterCache = new Map<string, { at: number; people: { user_id: string; login: string; avatar: string }[]; partial: boolean }>();

async function githubPeople(env: Env, userId: string, grant: Extract<RoomGrant, { ok: true }>) {
  let hit = rosterCache.get(grant.roomId);
  if (!hit || Date.now() - hit.at > 5 * 60_000) {
    let people: { user_id: string; login: string; avatar: string }[] = []; let partial = false;
    const token = isDev(env, userId) ? null : await githubTokenFor(env, userId);
    if (token) {
      const path = grant.kind === "org" ? `/orgs/${grant.owner}/members?per_page=100` : `/repos/${grant.owner}/${grant.repo}/collaborators?per_page=100`;
      const r = await gh(path, token);
      if (r.status === 200 && Array.isArray(r.body)) people = r.body.filter((x: any) => x?.id && x?.login).map((x: any) => ({ user_id: String(x.id), login: String(x.login), avatar: String(x.avatar_url ?? "") }));
      else partial = true; // e.g. 403: only people with push access may list collaborators
    }
    hit = { at: Date.now(), people, partial };
    rosterCache.set(grant.roomId, hit);
    if (rosterCache.size > 500) rosterCache.clear();
  }
  return hit;
}

async function roomSeen(env: Env, roomId: string) {
  const room = await env.ROOM.get(env.ROOM.idFromName(roomId)).fetch(new Request("https://room/roster"));
  return ((await room.json()) as { seen: any[] }).seen;
}

app.post("/rooms/roster", requireUser, async (c) => {
  const u = c.get("user");
  const lim = ipLimit(c, `roster:${u.sub}`, 10, 20); if (lim) return lim;
  const b = await c.req.json<{ kind?: string; owner?: string; repo?: string }>().catch(() => ({} as any));
  if ((b.kind !== "repo" && b.kind !== "org") || !validOwner(b.owner) || (b.kind === "repo" && !validRepo(b.repo))) return c.json({ error: "invalid_frame" }, 400);
  const grant = await authorize(c.env, u.sub, b.kind, b.owner, b.repo);
  if (!grant.ok) return c.json({ error: grant.code }, grant.code === "token_expired" ? 401 : 403);

  const hit = await githubPeople(c.env, u.sub, grant);
  return c.json({ members: mergeRoster(hit.people, await roomSeen(c.env, grant.roomId)), partial: hit.partial });
});

// ---- profile card: only for people in a room the caller can access ------------------------
const profileCache = new Map<string, { at: number; body: any }>();

app.post("/rooms/profile", requireUser, async (c) => {
  const u = c.get("user");
  const lim = ipLimit(c, `profile:${u.sub}`, 20, 30); if (lim) return lim;
  const b = await c.req.json<{ kind?: string; owner?: string; repo?: string; user_id?: string }>().catch(() => ({} as any));
  if ((b.kind !== "repo" && b.kind !== "org") || !validOwner(b.owner) || (b.kind === "repo" && !validRepo(b.repo)) || typeof b.user_id !== "string" || b.user_id.length > 40)
    return c.json({ error: "invalid_frame" }, 400);
  const grant = await authorize(c.env, u.sub, b.kind, b.owner, b.repo);
  if (!grant.ok) return c.json({ error: grant.code }, grant.code === "token_expired" ? 401 : 403);

  const people = await githubPeople(c.env, u.sub, grant);
  const roster = mergeRoster(people.people, await roomSeen(c.env, grant.roomId));
  const entry = roster.find((r) => r.user_id === b.user_id);
  if (!entry) return c.json({ error: "not_found" }, 404);   // never a lookup oracle for arbitrary GitHub users

  const key = `${grant.roomId}|${entry.user_id}`;
  const hit = profileCache.get(key);
  let gh_body: any = hit && Date.now() - hit.at < 10 * 60_000 ? hit.body : null;
  if (!gh_body) {
    const token = isDev(c.env, u.sub) || !/^\d+$/.test(entry.user_id) ? null : await githubTokenFor(c.env, u.sub);
    const r = token ? await gh(`/user/${entry.user_id}`, token) : null;
    gh_body = r?.status === 200 && r.body?.id ? r.body : { id: entry.user_id, login: entry.login };   // fall back to what we already know
    profileCache.set(key, { at: Date.now(), body: gh_body });
    if (profileCache.size > 1000) profileCache.clear();
  }
  return c.json({ profile: shapeProfile(gh_body, entry) });
});

// ---- images: signed, short-lived URLs (so the desktop client never puts a long-lived token in a command line)
const roomStub = (env: Env, roomId: string) => env.ROOM.get(env.ROOM.idFromName(roomId));

app.post("/rooms/image-upload", requireUser, async (c) => {
  const u = c.get("user");
  const lim = ipLimit(c, `imgup:${u.sub}`, 10, 20); if (lim) return lim;
  const b = await c.req.json<{ kind?: string; owner?: string; repo?: string }>().catch(() => ({} as any));
  if ((b.kind !== "repo" && b.kind !== "org") || !validOwner(b.owner) || (b.kind === "repo" && !validRepo(b.repo))) return c.json({ error: "invalid_frame" }, 400);
  const grant = await authorize(c.env, u.sub, b.kind, b.owner, b.repo);
  if (!grant.ok) return c.json({ error: grant.code }, grant.code === "token_expired" ? 401 : 403);
  const t = await signJWT({ typ: "imgup", room_id: grant.roomId, sub: u.sub }, c.env.JWT_SECRET, 300);
  return c.json({ url: `${new URL(c.req.url).origin}/img/up?t=${t}` });
});

app.post("/img/up", async (c) => {
  const claims = await verifyJWTAny<{ typ: string; room_id: string; sub: string }>(c.req.query("t") ?? "", jwtSecrets(c.env));
  if (!claims || claims.typ !== "imgup") return c.json({ error: "unauthorized" }, 401);
  const lim = ipLimit(c, `imgput:${claims.sub}`, 20, 40); if (lim) return lim;
  if (Number(c.req.header("content-length") ?? 0) > LIMITS.imageMax) return c.json({ error: "too_large" }, 413);
  const body = await c.req.arrayBuffer();
  if (body.byteLength > LIMITS.imageMax) return c.json({ error: "too_large" }, 413);
  const r = await roomStub(c.env, claims.room_id).fetch(new Request("https://room/upload", { method: "POST", headers: { "x-uploader": claims.sub }, body }));
  return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
});

app.post("/rooms/image-url", requireUser, async (c) => {
  const u = c.get("user");
  const lim = ipLimit(c, `imgurl:${u.sub}`, 60, 120); if (lim) return lim;
  const b = await c.req.json<{ kind?: string; owner?: string; repo?: string; id?: string }>().catch(() => ({} as any));
  if ((b.kind !== "repo" && b.kind !== "org") || !validOwner(b.owner) || (b.kind === "repo" && !validRepo(b.repo)) || typeof b.id !== "string" || !IMAGE_ID.test(b.id))
    return c.json({ error: "invalid_frame" }, 400);
  const grant = await authorize(c.env, u.sub, b.kind, b.owner, b.repo);   // membership re-checked (cached up to 60 s; the signed link is good for 10 min)
  if (!grant.ok) return c.json({ error: grant.code }, grant.code === "token_expired" ? 401 : 403);
  const t = await signJWT({ typ: "imgget", room_id: grant.roomId, id: b.id }, c.env.JWT_SECRET, 600);
  return c.json({ url: `${new URL(c.req.url).origin}/img/get?t=${t}` });
});

app.get("/img/get", async (c) => {
  const claims = await verifyJWTAny<{ typ: string; room_id: string; id: string }>(c.req.query("t") ?? "", jwtSecrets(c.env));
  if (!claims || claims.typ !== "imgget" || !IMAGE_ID.test(claims.id)) return c.text("unauthorized", 401);
  const r = await roomStub(c.env, claims.room_id).fetch(new Request(`https://room/image/${claims.id}`));
  if (!r.ok) return c.text("not found", 404);
  return new Response(r.body, { headers: { "Content-Type": r.headers.get("Content-Type") ?? "application/octet-stream", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=3600", "Content-Disposition": "inline" } });
});

// ---- websocket upgrade -------------------------------------------------------------------
app.get("/ws", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.text("expected websocket", 426);
  if (Number(c.req.query("v") ?? PROTOCOL_VERSION) !== PROTOCOL_VERSION) return c.text("unsupported version", 426);
  const t = c.req.query("ticket");
  const claims = t ? await verifyJWTAny<TicketClaims & { typ: string }>(t, jwtSecrets(c.env)) : null;
  if (!claims || claims.typ !== "ticket") return c.text("unauthorized", 401);
  const stub = c.env.ROOM.get(c.env.ROOM.idFromName(claims.room_id));
  const h = new Headers(c.req.raw.headers);
  h.set("x-ticket-claims", JSON.stringify(claims)); // set by us; any client-supplied value is overwritten
  return stub.fetch(new Request("https://room/ws", { headers: h }));
});

// ---- GitHub webhooks → hard revocation ---------------------------------------------------
// GitHub allows payloads up to 25 MB; real events for the types we handle are a few KB. Anything near this is not one of ours.
const WEBHOOK_MAX_BYTES = 2_000_000;
app.post("/webhooks/github", async (c) => {
  const secret = c.env.GH_WEBHOOK_SECRET;
  if (!secret) return c.text("not configured", 501);
  if (Number(c.req.header("content-length") ?? 0) > WEBHOOK_MAX_BYTES) return c.text("payload too large", 413);   // refuse before reading or hashing it
  const raw = await c.req.text();
  if (raw.length > WEBHOOK_MAX_BYTES) return c.text("payload too large", 413);
  const sig = c.req.header("X-Hub-Signature-256") ?? "";
  if (!timingSafeEqual(sig, `sha256=${await hmacSha256Hex(secret, raw)}`)) return c.text("bad signature", 401);
  const ev = c.req.header("X-GitHub-Event");
  let p: any; try { p = JSON.parse(raw); } catch { return c.text("bad json", 400); }
  if (!p || typeof p !== "object" || Array.isArray(p)) return c.text("bad json", 400);                         // "null", "[]", "42" parse fine but are not events
  const revokeIn = async (roomId: string, userId: string) => {
    await c.env.ROOM.get(c.env.ROOM.idFromName(roomId)).fetch(new Request("https://room/revoke", { method: "POST", body: JSON.stringify({ user_id: userId }) }));
  };
  if (ev === "organization" && p.action === "member_removed" && p.organization?.id && p.membership?.user?.id)
    await revokeIn(`org:${p.organization.id}`, String(p.membership.user.id));
  if (ev === "member" && p.action === "removed" && p.repository?.id && p.member?.id)
    await revokeIn(`repo:${p.repository.id}`, String(p.member.id));

  // PR / review / CI activity → a system message in the repo's room (only if people have opened it).
  const evt = eventToMessage(ev ?? "", p, c.req.header("X-GitHub-Delivery") ?? crypto.randomUUID());
  if (evt && p.repository) {
    let roomId: string | null = null;
    if (c.env.DEV_AUTH === "1" && typeof p.repository.full_name === "string") {                       // local dev rooms are named by repo, not id
      const [o, r] = p.repository.full_name.split("/");
      if (validOwner(o) && validRepo(r)) roomId = `repo:dev-${`${o}/${r}`.toLowerCase()}`;
      const ids = new Map<string, string>();                                                          // dev users are "dev:<login>", not numeric ids
      for (const u of [p.sender, p.requested_reviewer, p.pull_request?.user, p.review?.user]) if (u?.id && u?.login) ids.set(String(u.id), `dev:${String(u.login).toLowerCase()}`);
      evt.notify = evt.notify.map((id) => ids.get(id) ?? id);
      if (evt.remember) evt.remember.author = ids.get(evt.remember.author) ?? evt.remember.author;
    } else if (Number.isInteger(p.repository.id)) roomId = `repo:${p.repository.id}`;
    if (roomId) await c.env.ROOM.get(c.env.ROOM.idFromName(roomId)).fetch(new Request("https://room/event", { method: "POST", body: JSON.stringify(evt) }));
  }
  return c.text("ok");
});

export default app;
