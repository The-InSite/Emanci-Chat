import { ROOM_SCHEMA } from "./schema";
import { pruneRoom, deleteMessageImages } from "./retention";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { CLOSE, LIMITS, PROTOCOL_VERSION, REACTIONS, REPORT_REASONS, type ErrorCode } from "./protocol";
import type { RoomEvent } from "./ghevents";
import { EDIT_WINDOW_MS, TokenBucket, replySnippet, UserLimiter, extractMentions, parseStatus, shownStatus, sniffImage, imageWithinLimits, validateAttachments, validateBody, type Action, type Status } from "./engine";

export interface TicketClaims {
  jti: string; sub: string; login: string; avatar: string;
  room_id: string; kind: "repo" | "org"; owner: string; repo?: string; auth_at: number;
  /** GitHub says this person maintains or administers the repo (or admins the org). Re-read on every new ticket. */
  mod?: boolean;
}

interface Att {
  uid: string; login: string; avatar: string; authAt: number; connectedAt: number;
  mod: boolean; hello: boolean; status: Status; branch?: string; presenceAt: number;
  reauthDeadline?: number;
}

const LEAVE_GRACE_MS = 8000;
const HELLO_TIMEOUT_MS = 5000;
const REAUTH_AFTER_MS = 30 * 60_000;
const REAUTH_GRACE_MS = 60_000;
const DAY = 86_400_000;

export class RoomDO extends DurableObject<Env> {
  private limiters = new Map<string, UserLimiter>();
  private roomMeta: { kind: "repo" | "org"; owner: string; repo?: string; room_id: string } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
    const sql = ctx.storage.sql;
    for (const stmt of ROOM_SCHEMA) sql.exec(stmt);
  }

  private uploadBuckets = new Map<string, TokenBucket>();

  // ---- HTTP entry points (called only by the Worker) ------------------------------------------
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/revoke" && req.method === "POST") {
      const { user_id } = (await req.json()) as { user_id: string };
      this.revoke(String(user_id));
      return new Response("ok");
    }
    if (url.pathname === "/roster" && req.method === "GET") {
      const seen = this.ctx.storage.sql.exec(`SELECT user_id, login, avatar, last_seen FROM members WHERE revoked_at = 0 ORDER BY last_seen DESC LIMIT 500`).toArray();
      return Response.json({ seen, online: this.onlineList().map((p: any) => p.user_id) });
    }
    if (url.pathname === "/blocked" && req.method === "GET") return Response.json({ banned: this.banned(url.searchParams.get("uid") ?? "") });
    if (url.pathname === "/upload" && req.method === "POST") return this.upload(req);
    if (url.pathname === "/event" && req.method === "POST") return this.postEvent((await req.json()) as RoomEvent);
    if (url.pathname.startsWith("/image/") && req.method === "GET") {
      const r = this.ctx.storage.sql.exec(`SELECT mime, data FROM images WHERE id = ?`, url.pathname.slice(7)).toArray()[0] as any;
      return r ? new Response(r.data as ArrayBuffer, { headers: { "Content-Type": r.mime } }) : new Response("not found", { status: 404 });
    }
    if (url.pathname !== "/ws" || req.headers.get("Upgrade") !== "websocket") return new Response("not found", { status: 404 });

    let claims: TicketClaims;
    try { claims = JSON.parse(req.headers.get("x-ticket-claims") ?? ""); } catch { return new Response("bad", { status: 400 }); }
    const now = Date.now();
    const sql = this.ctx.storage.sql;

    sql.exec(`DELETE FROM used_tickets WHERE exp < ?`, now);
    const seen = sql.exec(`SELECT 1 FROM used_tickets WHERE jti = ?`, claims.jti).toArray();
    if (seen.length) return new Response("ticket reused", { status: 401 });
    sql.exec(`INSERT INTO used_tickets (jti, exp) VALUES (?, ?)`, claims.jti, now + 120_000);

    const mem = sql.exec(`SELECT revoked_at FROM members WHERE user_id = ?`, claims.sub).toArray()[0] as any;
    if (mem && claims.auth_at <= mem.revoked_at) return new Response("revoked", { status: 403 });

    if (!claims.mod && this.banned(claims.sub)) return new Response("removed", { status: 403 });
    this.rememberMeta(claims);
    // cap sockets per user: drop the oldest
    const mine = this.ctx.getWebSockets().filter((w) => (w.deserializeAttachment() as Att | null)?.uid === claims.sub);
    while (mine.length >= LIMITS.socketsPerUserPerRoom) this.closeWith(mine.shift()!, CLOSE.replaced, "replaced");

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    const att: Att = {
      uid: claims.sub, login: claims.login, avatar: claims.avatar, authAt: claims.auth_at,
      connectedAt: now, mod: claims.mod === true, hello: false, status: "active", presenceAt: now,
    };
    server.serializeAttachment(att);
    await this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  private rememberMeta(c: TicketClaims) {
    this.roomMeta = { kind: c.kind, owner: c.owner, repo: c.repo, room_id: c.room_id };
    this.ctx.storage.sql.exec(`INSERT INTO meta (k, v) VALUES ('room', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, JSON.stringify(this.roomMeta));
  }
  private meta() {
    if (this.roomMeta) return this.roomMeta;
    const r = this.ctx.storage.sql.exec(`SELECT v FROM meta WHERE k = 'room'`).toArray()[0] as any;
    this.roomMeta = r ? JSON.parse(r.v) : { kind: "repo", owner: "", room_id: "" };
    return this.roomMeta!;
  }

  // ---- helpers -----------------------------------------------------------------------------
  private att(ws: WebSocket): Att { return ws.deserializeAttachment() as Att; }
  private send(ws: WebSocket, obj: unknown) { try { ws.send(JSON.stringify(obj)); } catch { /* socket gone */ } }
  private broadcast(obj: unknown, except?: WebSocket) {
    const s = JSON.stringify(obj);
    for (const w of this.ctx.getWebSockets()) {
      if (w === except || !this.att(w)?.hello) continue;
      try { w.send(s); } catch { /* ignore */ }
    }
  }
  private closeWith(ws: WebSocket, code: number, reason: string) {
    this.send(ws, { t: "closing", code, reason });
    try { ws.close(code, reason.slice(0, 100)); } catch { /* ignore */ }
  }
  private err(ws: WebSocket, code: ErrorCode, extra: Record<string, unknown> = {}) { this.send(ws, { t: "msg.err", code, ...extra }); }
  private socketsOf(uid: string) { return this.ctx.getWebSockets().filter((w) => { const a = this.att(w); return a?.uid === uid && a.hello; }); }

  // ---- moderation state -----------------------------------------------------------------------
  private block(uid: string): { user_id: string; login: string; kind: string; until: number; by_login: string } | undefined {
    return this.ctx.storage.sql.exec(`SELECT user_id, login, kind, until, by_login FROM blocks WHERE user_id = ?`, uid).toArray()[0] as any;
  }
  private banned(uid: string): boolean { return this.block(uid)?.kind === "ban"; }
  /** When an active mute ends (0 = until unmuted), or null when the person is not muted. Expired mutes count as none. */
  private mutedUntil(uid: string): number | null {
    const b = this.block(uid);
    if (!b || b.kind !== "mute") return null;
    return b.until === 0 || b.until > Date.now() ? b.until : null;
  }
  private isModUid(uid: string): boolean { return this.socketsOf(uid).some((w) => this.att(w).mod); }
  /** Moderators are never muted: GitHub decides who they are, so a mod is not blocked by a stale or mistaken mute. */
  private mutedFor(ws: WebSocket, a: Att): boolean {
    if (a.mod) return false;
    const until = this.mutedUntil(a.uid);
    if (until === null) return false;
    this.err(ws, "muted", { until });
    return true;
  }

  private limiter(uid: string) {
    let l = this.limiters.get(uid);
    if (!l) { l = new UserLimiter(); this.limiters.set(uid, l); }
    return l;
  }
  private limited(ws: WebSocket, uid: string, action: Action, errOnLimit = true, extra: Record<string, unknown> = {}): boolean {
    const r = this.limiter(uid).check(action, Date.now());
    if (r.ok) return false;
    if (errOnLimit) this.err(ws, "rate_limited", { retry_after_ms: r.retryAfterMs, ...extra });
    if (r.abuse) this.closeWith(ws, CLOSE.abuse, "rate abuse");
    return true;
  }

  private presenceOf(uid: string) {
    const socks = this.socketsOf(uid).map((w) => this.att(w));
    if (!socks.length) return null;
    const status = shownStatus(socks);
    if (!status) return null;                                   // appearing offline
    const latest = socks.filter((s) => s.status !== "invisible").reduce((a, b) => (b.presenceAt > a.presenceAt ? b : a));
    const since = Math.min(...socks.map((s) => s.connectedAt));
    const branch = this.meta().kind === "repo" ? latest.branch : undefined;
    return { user_id: uid, login: latest.login, avatar: latest.avatar, status, branch, since };
  }
  private onlineList() {
    const ids = new Set<string>();
    for (const w of this.ctx.getWebSockets()) { const a = this.att(w); if (a?.hello) ids.add(a.uid); }
    return [...ids].map((id) => this.presenceOf(id)!).filter(Boolean);
  }

  /** Message rows plus their reactions and reply previews, using two queries however many rows there are. */
  private rows(list: any[]) {
    if (!list.length) return [];
    const sql = this.ctx.storage.sql;
    const reactions = new Map<number, Record<string, string[]>>();
    const seqs = list.map((r) => r.seq as number);
    for (let i = 0; i < seqs.length; i += 100) {
      const chunk = seqs.slice(i, i + 100);
      for (const x of sql.exec(`SELECT seq, emoji, user_id FROM reactions WHERE seq IN (${chunk.map(() => "?").join(",")}) ORDER BY rowid`, ...chunk).toArray() as any[]) {
        const m = reactions.get(x.seq) ?? {}; (m[x.emoji] ??= []).push(x.user_id); reactions.set(x.seq, m);
      }
    }
    const parents = [...new Set(list.map((r) => r.reply_to).filter((n) => Number.isInteger(n)))] as number[];
    const pv = new Map<number, any>();
    for (let i = 0; i < parents.length; i += 100) {
      const chunk = parents.slice(i, i + 100);
      for (const p of sql.exec(`SELECT seq, author_login, body, ctx, deleted FROM messages WHERE seq IN (${chunk.map(() => "?").join(",")})`, ...chunk).toArray() as any[])
        pv.set(p.seq, { seq: p.seq, author: p.author_login, snippet: replySnippet(p) });
    }
    return list.map((r) => ({ ...this.row(r), reactions: reactions.get(r.seq), reply: r.reply_to != null ? pv.get(r.reply_to) : undefined }));
  }

  private row(r: any) {
    return {
      seq: r.seq, id: r.id, client_id: r.client_id,
      author: { user_id: r.author_id, login: r.author_login, avatar: r.author_avatar },
      body: r.deleted ? "" : r.body, ctx: r.deleted ? [] : JSON.parse(r.ctx), mentions: JSON.parse(r.mentions),
      reply_to: r.reply_to ?? undefined, system: String(r.author_id).startsWith("system:") ? true : undefined, ts: r.ts, edited_at: r.edited_at ?? undefined, deleted: r.deleted ? true : undefined,
    };
  }
  private head(): number {
    return ((this.ctx.storage.sql.exec(`SELECT COALESCE(MAX(seq),0) AS h FROM messages`).toArray()[0] as any).h as number) ?? 0;
  }
  private memberMap(): Map<string, string> {
    const m = new Map<string, string>();
    for (const r of this.ctx.storage.sql.exec(`SELECT user_id, login FROM members WHERE revoked_at = 0`).toArray() as any[]) m.set(r.login.toLowerCase(), r.user_id);
    return m;
  }

  // ---- WebSocket handlers -------------------------------------------------------------------
  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const a = this.att(ws);
    if (!a) return;
    if (typeof data !== "string" || data.length > LIMITS.frameMax) return this.closeWith(ws, CLOSE.badFrame, "bad frame");
    let f: any;
    try { f = JSON.parse(data); } catch { return this.closeWith(ws, CLOSE.badFrame, "bad json"); }
    if (!f || typeof f.t !== "string") return this.closeWith(ws, CLOSE.badFrame, "bad frame");
    if (!a.hello && f.t !== "hello") return this.closeWith(ws, CLOSE.badFrame, "hello first");

    switch (f.t) {
      case "hello": return this.onHello(ws, a, f);
      case "msg.send": return this.onSend(ws, a, f);
      case "msg.edit": return this.onEdit(ws, a, f);
      case "msg.delete": return this.onDelete(ws, a, f);
      case "react": return this.onReact(ws, a, f);
      case "msg.report": return this.onReport(ws, a, f);
      case "mod.resolve": return this.onResolve(ws, a, f);
      case "mod.log": return this.onModLog(ws, a);
      case "mod.mute": case "mod.unmute": case "mod.remove": case "mod.restore": return this.onMod(ws, a, f);
      case "typing":
        if (this.limited(ws, a.uid, "typing", false)) return;
        if (a.status === "invisible") return;
        return this.broadcast({ t: "typing", user_id: a.uid, on: f.on === true }, ws);
      case "presence.set": return this.onPresence(ws, a, f);
      case "read": {
        if (this.limited(ws, a.uid, "read", false)) return;          // silent: it is a background hint, not something to answer
        if (!Number.isInteger(f.seq) || f.seq < 0) return;
        this.ctx.storage.sql.exec(`UPDATE members SET last_read_seq = MAX(last_read_seq, ?) WHERE user_id = ?`, Math.min(f.seq, this.head()), a.uid);
        return;
      }
      case "history.before": {
        if (this.limited(ws, a.uid, "history")) return;
        const before = Number.isInteger(f.before_seq) ? f.before_seq : this.head() + 1;
        const limit = Math.max(1, Math.min(Number.isInteger(f.limit) ? f.limit : 50, LIMITS.historyPageMax));
        const rows = this.ctx.storage.sql.exec(`SELECT * FROM messages WHERE seq < ? ORDER BY seq DESC LIMIT ?`, before, limit + 1).toArray();
        const has_more = rows.length > limit;
        return this.send(ws, { t: "history.page", messages: this.rows(rows.slice(0, limit).reverse()), has_more });
      }
      default: return this.closeWith(ws, CLOSE.badFrame, "unknown frame");
    }
  }

  private onHello(ws: WebSocket, a: Att, f: any) {
    if (f.v !== PROTOCOL_VERSION) return this.closeWith(ws, CLOSE.version, "unsupported version");
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const wasOnline = this.presenceOf(a.uid) !== null;
    a.hello = true;
    a.status = parseStatus(f.presence?.status);
    if (typeof f.presence?.branch === "string" && f.presence.branch.length <= LIMITS.branchMax && !/[\u0000-\u001F]/.test(f.presence.branch)) a.branch = f.presence.branch;
    a.presenceAt = now;
    ws.serializeAttachment(a);

    // Appearing offline must not leak through "last seen" either.
    sql.exec(`INSERT INTO members (user_id, login, avatar, last_seen) VALUES (?, ?, ?, ?)
              ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, avatar = excluded.avatar, last_seen = CASE WHEN ? THEN last_seen ELSE excluded.last_seen END`,
      a.uid, a.login, a.avatar, a.status === "invisible" ? 0 : now, a.status === "invisible" ? 1 : 0);
    const pendingLeave = sql.exec(`SELECT 1 FROM leaves WHERE user_id = ?`, a.uid).toArray().length > 0;
    sql.exec(`DELETE FROM leaves WHERE user_id = ?`, a.uid);

    const head = this.head();
    const lastSeq = Number.isInteger(f.last_seq) && f.last_seq >= 0 ? (f.last_seq as number) : undefined;
    let rows: any[]; let gap: boolean;
    if (lastSeq !== undefined && lastSeq <= head && head - lastSeq <= LIMITS.resumeBacklogMax) {
      rows = sql.exec(`SELECT * FROM messages WHERE seq > ? ORDER BY seq ASC`, lastSeq).toArray(); gap = false;
    } else {
      rows = sql.exec(`SELECT * FROM messages ORDER BY seq DESC LIMIT ?`, LIMITS.welcomeBacklog).toArray().reverse(); gap = true;
    }
    const me = sql.exec(`SELECT last_read_seq FROM members WHERE user_id = ?`, a.uid).toArray()[0] as any;
    const members = sql.exec(`SELECT user_id, login, avatar, last_seen FROM members WHERE revoked_at = 0 ORDER BY last_seen DESC LIMIT 200`).toArray();
    const m = this.meta();
    this.send(ws, {
      t: "welcome", v: PROTOCOL_VERSION,
      room: { id: m.room_id, kind: m.kind, owner: m.owner, repo: m.repo },
      me: { user_id: a.uid, login: a.login, avatar: a.avatar, mod: a.mod, muted_until: a.mod ? undefined : this.mutedUntil(a.uid) ?? undefined },
      blocks: a.mod ? this.activeBlocks() : undefined,
      reports: a.mod ? this.openReports() : undefined,
      head_seq: head, last_read_seq: me?.last_read_seq ?? 0, members, online: this.onlineList(), backlog: this.rows(rows), gap,
    });
    if (!wasOnline && !pendingLeave && this.presenceOf(a.uid)) this.broadcast({ t: "presence.join", ...this.presenceOf(a.uid) }, ws);
  }

  private onPresence(ws: WebSocket, a: Att, f: any) {
    if (this.limited(ws, a.uid, "presence", false)) return;
    const before = this.presenceOf(a.uid) !== null;
    a.status = parseStatus(f.status);
    if (f.branch === null || f.branch === undefined) a.branch = undefined;
    else if (typeof f.branch === "string" && f.branch.length <= LIMITS.branchMax && !/[\u0000-\u001F]/.test(f.branch)) a.branch = f.branch;
    a.presenceAt = Date.now();
    ws.serializeAttachment(a);
    const now = this.presenceOf(a.uid);
    if (before && !now) { this.broadcast({ t: "typing", user_id: a.uid, on: false }); this.broadcast({ t: "presence.leave", user_id: a.uid }); }
    else if (!before && now) this.broadcast({ t: "presence.join", ...now });
    else if (now) this.broadcast({ t: "presence.update", ...now });
  }

  private onSend(ws: WebSocket, a: Att, f: any) {
    if (this.mutedFor(ws, a)) return;
    if (typeof f.client_id !== "string" || f.client_id.length < 8 || f.client_id.length > 64) return this.err(ws, "invalid_frame");
    const m = this.meta();
    const ctx = validateAttachments(f.ctx, { owner: m.owner, repo: m.repo });
    if (!ctx.ok) return this.err(ws, ctx.code, { client_id: f.client_id });
    const sql = this.ctx.storage.sql;
    // Images must be this user's own upload to this room; fill in the real type/size from storage.
    for (let i = 0; i < ctx.value.length; i++) {
      const at = ctx.value[i];
      if (at.kind !== "image") continue;
      const r = sql.exec(`SELECT uploader, mime, w, h, size FROM images WHERE id = ?`, at.id).toArray()[0] as any;
      if (!r || r.uploader !== a.uid) return this.err(ws, "invalid_frame", { client_id: f.client_id });
      ctx.value[i] = { kind: "image", id: at.id, mime: r.mime, w: r.w, h: r.h, bytes: r.size };
    }
    const hasImage = ctx.value.some((x) => x.kind === "image");
    let body = validateBody(f.body);
    if (!body.ok && body.code === "empty_body" && hasImage) body = { ok: true, value: "" };   // a picture alone is a message
    if (!body.ok) return this.err(ws, body.code, { client_id: f.client_id });

    // Idempotent replay: same (author, client_id) returns the stored message without counting against limits.
    const existing = sql.exec(`SELECT seq, ts FROM messages WHERE author_id = ? AND client_id = ?`, a.uid, f.client_id).toArray()[0] as any;
    if (existing) return this.send(ws, { t: "msg.ack", client_id: f.client_id, seq: existing.seq, ts: existing.ts });

    if (this.limited(ws, a.uid, "send", true, { client_id: f.client_id })) return;
    const now = Date.now();
    if (this.limiter(a.uid).isDuplicate(body.value, now)) return this.err(ws, "duplicate", { client_id: f.client_id });

    let replyTo: number | null = null;
    if (Number.isInteger(f.reply_to)) {
      const ok = sql.exec(`SELECT 1 FROM messages WHERE seq = ?`, f.reply_to).toArray().length > 0;
      if (ok) replyTo = f.reply_to;
    }
    const mentions = extractMentions(body.value, this.memberMap());
    if (replyTo !== null) {                                                  // a reply notifies the author of the message it answers
      const parent = sql.exec(`SELECT author_id FROM messages WHERE seq = ?`, replyTo).toArray()[0] as any;
      if (parent && parent.author_id !== a.uid && !mentions.includes(parent.author_id)) mentions.push(parent.author_id);
    }
    const id = crypto.randomUUID();
    const row = sql.exec(
      `INSERT INTO messages (id, client_id, author_id, author_login, author_avatar, body, ctx, mentions, reply_to, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      id, f.client_id, a.uid, a.login, a.avatar, body.value, JSON.stringify(ctx.value), JSON.stringify(mentions), replyTo, now,
    ).toArray()[0];
    this.send(ws, { t: "msg.ack", client_id: f.client_id, seq: (row as any).seq, ts: now });
    this.broadcast({ t: "msg.new", message: this.rows([row])[0] });
  }

  private onReact(ws: WebSocket, a: Att, f: any) {
    if (this.mutedFor(ws, a)) return;
    if (this.limited(ws, a.uid, "react", true)) return;
    if (!Number.isInteger(f.seq) || typeof f.emoji !== "string" || !(REACTIONS as readonly string[]).includes(f.emoji) || typeof f.on !== "boolean") return this.err(ws, "invalid_frame");
    const sql = this.ctx.storage.sql;
    const msg = sql.exec(`SELECT deleted FROM messages WHERE seq = ?`, f.seq).toArray()[0] as any;
    if (!msg || msg.deleted) return this.err(ws, "invalid_frame");
    const changed = f.on
      ? sql.exec(`INSERT OR IGNORE INTO reactions (seq, user_id, emoji) VALUES (?, ?, ?)`, f.seq, a.uid, f.emoji).rowsWritten > 0
      : sql.exec(`DELETE FROM reactions WHERE seq = ? AND user_id = ? AND emoji = ?`, f.seq, a.uid, f.emoji).rowsWritten > 0;
    if (changed) this.broadcast({ t: "reaction", seq: f.seq, user_id: a.uid, emoji: f.emoji, on: f.on });
  }

  private ownMessage(ws: WebSocket, a: Att, seq: unknown, requireWindow: boolean): any | null {
    if (!Number.isInteger(seq)) { this.err(ws, "invalid_frame"); return null; }
    const r = this.ctx.storage.sql.exec(`SELECT * FROM messages WHERE seq = ?`, seq).toArray()[0] as any;
    if (!r || r.deleted) { this.err(ws, "invalid_frame"); return null; }
    if (r.author_id !== a.uid) { this.err(ws, "not_author"); return null; }
    if (requireWindow && Date.now() - r.ts > EDIT_WINDOW_MS) { this.err(ws, "edit_window_closed"); return null; }
    return r;
  }

  private onEdit(ws: WebSocket, a: Att, f: any) {
    if (this.mutedFor(ws, a)) return;
    if (this.limited(ws, a.uid, "edit")) return;
    const r = this.ownMessage(ws, a, f.seq, true); if (!r) return;
    const body = validateBody(f.body); if (!body.ok) return this.err(ws, body.code);
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const mentions = extractMentions(body.value, this.memberMap());
    if (r.reply_to != null) {                                  // keep the automatic "you were replied to" mention
      const parent = sql.exec(`SELECT author_id FROM messages WHERE seq = ?`, r.reply_to).toArray()[0] as any;
      if (parent && parent.author_id !== a.uid && !mentions.includes(parent.author_id)) mentions.push(parent.author_id);
    }
    sql.exec(`UPDATE messages SET body = ?, mentions = ?, edited_at = ? WHERE seq = ?`, body.value, JSON.stringify(mentions), now, r.seq);
    this.broadcast({ t: "msg.edited", seq: r.seq, body: body.value, mentions, edited_at: now });
  }

  private onDelete(ws: WebSocket, a: Att, f: any) {
    if (this.limited(ws, a.uid, "edit")) return;
    const sql = this.ctx.storage.sql;
    if (!Number.isInteger(f.seq)) return this.err(ws, "invalid_frame");
    const r = sql.exec(`SELECT * FROM messages WHERE seq = ?`, f.seq).toArray()[0] as any;
    if (!r || r.deleted) return this.err(ws, "invalid_frame");
    const own = r.author_id === a.uid;
    if (!own && !a.mod) return this.err(ws, "not_author");
    deleteMessageImages(sql, r.seq, r.author_id);                                             // the pictures go with the message
    sql.exec(`UPDATE messages SET deleted = 1, body = '', ctx = '[]', mentions = '[]' WHERE seq = ?`, r.seq);
    sql.exec(`DELETE FROM reactions WHERE seq = ?`, r.seq);
    this.resolveReportsFor(r.seq, own ? "the author" : a.login);
    if (own) return this.broadcast({ t: "msg.deleted", seq: r.seq });
    sql.exec(`INSERT INTO mod_log (ts, actor_id, actor_login, action, target_seq, target_id, target_login) VALUES (?, ?, ?, 'delete', ?, ?, ?)`,
      Date.now(), a.uid, a.login, r.seq, r.author_id, r.author_login);
    this.broadcast({ t: "msg.deleted", seq: r.seq, by: a.login });                          // everyone can see it was a moderator, and who
  }

  private broadcastMods(obj: unknown) {
    const s = JSON.stringify(obj);
    for (const w of this.ctx.getWebSockets()) { const x = this.att(w); if (x?.hello && x.mod) { try { w.send(s); } catch { /* ignore */ } } }
  }
  private openReports() {
    return this.ctx.storage.sql.exec(`SELECT id, ts, seq, reporter_login AS reporter, target_id, target_login AS target, reason, excerpt FROM reports WHERE resolved_at IS NULL ORDER BY ts DESC LIMIT 50`).toArray();
  }
  /** Reports about a message are done once the message is gone. */
  private resolveReportsFor(seq: number, by: string) {
    const sql = this.ctx.storage.sql;
    const ids = (sql.exec(`SELECT id FROM reports WHERE seq = ? AND resolved_at IS NULL`, seq).toArray() as any[]).map((x) => x.id);
    if (!ids.length) return;
    sql.exec(`UPDATE reports SET resolved_by = ?, resolved_at = ? WHERE seq = ? AND resolved_at IS NULL`, by, Date.now(), seq);
    this.broadcastMods({ t: "report.resolved", ids, by });
  }

  /** msg.report {seq, reason}: anyone in the room can flag someone else's message for the moderators. */
  private onReport(ws: WebSocket, a: Att, f: any) {
    if (this.limited(ws, a.uid, "report")) return;
    if (!Number.isInteger(f.seq) || typeof f.reason !== "string" || !(REPORT_REASONS as readonly string[]).includes(f.reason)) return this.err(ws, "invalid_frame");
    const sql = this.ctx.storage.sql;
    const msg = sql.exec(`SELECT seq, author_id, author_login, body, deleted FROM messages WHERE seq = ?`, f.seq).toArray()[0] as any;
    if (!msg || msg.deleted || msg.author_id === a.uid || String(msg.author_id).startsWith("system:")) return this.err(ws, "invalid_frame");
    const excerpt = String(msg.body).replace(/\s+/g, " ").slice(0, 200);
    const row = sql.exec(`INSERT OR IGNORE INTO reports (ts, seq, reporter_id, reporter_login, target_id, target_login, reason, excerpt) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, ts`,
      Date.now(), msg.seq, a.uid, a.login, msg.author_id, msg.author_login, f.reason, excerpt).toArray()[0] as any;
    if (!row) return this.err(ws, "duplicate");                                  // you already reported this message
    this.send(ws, { t: "report.ok", seq: msg.seq });
    this.broadcastMods({ t: "report.new", report: { id: row.id, ts: row.ts, seq: msg.seq, reporter: a.login, target_id: msg.author_id, target: msg.author_login, reason: f.reason, excerpt } });
  }

  /** mod.resolve {id}: dismiss a report without touching the message. */
  private onResolve(ws: WebSocket, a: Att, f: any) {
    if (this.limited(ws, a.uid, "edit")) return;
    if (!a.mod) return this.err(ws, "not_moderator");
    if (!Number.isInteger(f.id)) return this.err(ws, "invalid_frame");
    const sql = this.ctx.storage.sql;
    const r = sql.exec(`UPDATE reports SET resolved_by = ?, resolved_at = ? WHERE id = ? AND resolved_at IS NULL RETURNING seq`, a.login, Date.now(), f.id).toArray()[0] as any;
    if (!r) return this.err(ws, "invalid_frame");
    sql.exec(`INSERT INTO mod_log (ts, actor_id, actor_login, action, target_seq) VALUES (?, ?, ?, 'dismiss_report', ?)`, Date.now(), a.uid, a.login, r.seq);
    this.broadcastMods({ t: "report.resolved", ids: [f.id], by: a.login });
  }

  /** mod.log: the latest moderator actions, newest first. */
  private onModLog(ws: WebSocket, a: Att) {
    if (this.limited(ws, a.uid, "history")) return;
    if (!a.mod) return this.err(ws, "not_moderator");
    this.send(ws, { t: "mod.log", entries: this.ctx.storage.sql.exec(`SELECT ts, actor_login AS actor, action, target_login AS target, target_seq AS seq FROM mod_log ORDER BY id DESC LIMIT 50`).toArray() });
  }

  private activeBlocks() {
    const now = Date.now();
    return (this.ctx.storage.sql.exec(`SELECT user_id, login, kind, until FROM blocks ORDER BY ts DESC LIMIT 200`).toArray() as any[]).filter((b) => b.kind === "ban" || b.until === 0 || b.until > now);
  }

  /** mod.mute {user_id, minutes} · mod.unmute {user_id} · mod.remove {user_id} · mod.restore {user_id}. Moderators only; never against a moderator or yourself. */
  private onMod(ws: WebSocket, a: Att, f: any) {
    if (this.limited(ws, a.uid, "edit")) return;
    if (!a.mod) return this.err(ws, "not_moderator");
    const sql = this.ctx.storage.sql;
    const uid = typeof f.user_id === "string" && f.user_id.length <= 100 ? f.user_id : "";
    if (!uid || uid === a.uid || uid.startsWith("system:")) return this.err(ws, "invalid_frame");
    const target = sql.exec(`SELECT user_id, login FROM members WHERE user_id = ?`, uid).toArray()[0] as any;
    if (!target) return this.err(ws, "invalid_frame");
    if (this.isModUid(uid) && (f.t === "mod.mute" || f.t === "mod.remove")) return this.err(ws, "target_is_moderator");
    const now = Date.now();
    const action = f.t.slice(4) as "mute" | "unmute" | "remove" | "restore";
    let until = 0;
    if (action === "mute") {
      if (f.minutes !== 0 && ![10, 60, 1440, 10080].includes(f.minutes)) return this.err(ws, "invalid_frame");
      until = f.minutes === 0 ? 0 : now + f.minutes * 60_000;
      sql.exec(`INSERT INTO blocks (user_id, login, kind, until, by_login, ts) VALUES (?, ?, 'mute', ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET kind = 'mute', until = excluded.until, by_login = excluded.by_login, ts = excluded.ts, login = excluded.login`, uid, target.login, until, a.login, now);
    } else if (action === "remove") {
      sql.exec(`INSERT INTO blocks (user_id, login, kind, until, by_login, ts) VALUES (?, ?, 'ban', 0, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET kind = 'ban', until = 0, by_login = excluded.by_login, ts = excluded.ts, login = excluded.login`, uid, target.login, a.login, now);
    } else {
      sql.exec(`DELETE FROM blocks WHERE user_id = ? AND kind = ?`, uid, action === "unmute" ? "mute" : "ban");
    }
    sql.exec(`INSERT INTO mod_log (ts, actor_id, actor_login, action, target_id, target_login) VALUES (?, ?, ?, ?, ?, ?)`, now, a.uid, a.login, action, uid, target.login);
    for (const w of this.socketsOf(uid)) {
      if (action === "remove") this.closeWith(w, CLOSE.removed, "removed by a moderator");
      else if (action === "mute") this.send(w, { t: "you.muted", until });
      else if (action === "unmute") this.send(w, { t: "you.unmuted" });
    }
    this.broadcast({ t: "mod.event", action, target: { user_id: uid, login: target.login }, by: a.login, until: action === "mute" ? until : undefined });
  }

  async webSocketClose(ws: WebSocket) { await this.onGone(ws); }
  async webSocketError(ws: WebSocket) { await this.onGone(ws); }

  private async onGone(ws: WebSocket) {
    const a = this.att(ws);
    try { ws.close(1000); } catch { /* already closed */ }
    if (!a?.hello) return;
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    if (a.status !== "invisible") sql.exec(`UPDATE members SET last_seen = ? WHERE user_id = ?`, now, a.uid);
    // getWebSockets() may still list this socket while closing; ignore it explicitly
    const others = this.ctx.getWebSockets().filter((w) => w !== ws && this.att(w)?.uid === a.uid && this.att(w)?.hello);
    if (!others.length) {
      this.broadcast({ t: "typing", user_id: a.uid, on: false }, ws);
      sql.exec(`INSERT INTO leaves (user_id, at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET at = excluded.at`, a.uid, now + LEAVE_GRACE_MS);
    }
    await this.scheduleAlarm();
  }

  private eventBucket = new TokenBucket(20, 20 / 600, Date.now());

  /** A GitHub event as a system message. Only for rooms people have already opened; a flood is dropped. */
  private postEvent(e: RoomEvent): Response {
    const sql = this.ctx.storage.sql;
    const m = this.meta();
    if (!m.room_id) return new Response(null, { status: 204 });                 // nobody has opened this room yet
    if (!e || typeof e.key !== "string" || e.key.length > 200 || !Array.isArray(e.ctx) || !Array.isArray(e.notify)) return new Response("bad", { status: 400 });
    const now = Date.now();

    if (e.remember && Number.isInteger(e.remember.pr)) sql.exec(`INSERT OR REPLACE INTO prs (number, author, ts) VALUES (?, ?, ?)`, e.remember.pr, String(e.remember.author), now);
    if (e.ci) {
      const prev = (sql.exec(`SELECT state FROM ci_state WHERE id = ?`, e.ci.id).toArray()[0] as any)?.state as string | undefined;
      sql.exec(`INSERT INTO ci_state (id, state, ts) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, ts = excluded.ts`, e.ci.id, e.ci.result, now);
      if (e.ci.result === "pass" && prev !== "fail") return new Response(null, { status: 204 });   // green after green is not news
    }

    const body = validateBody(e.body); if (!body.ok) return new Response("bad", { status: 400 });
    const ctx = validateAttachments(e.ctx, { owner: m.owner, repo: m.repo });
    if (!ctx.ok) return new Response(null, { status: 204 });                     // e.g. the repo was renamed: don't post misleading links
    if (this.eventBucket.take(now)) return new Response("slow down", { status: 429 });

    let want = e.notify.map(String);
    if (e.ci?.pr !== undefined) {
      const a = (sql.exec(`SELECT author FROM prs WHERE number = ?`, e.ci.pr).toArray()[0] as any)?.author;
      if (a) want.push(String(a));
    }
    want = [...new Set(want)].slice(0, 10);
    const mentions = want.length
      ? (sql.exec(`SELECT user_id FROM members WHERE revoked_at = 0 AND user_id IN (${want.map(() => "?").join(",")})`, ...want).toArray() as any[]).map((r) => r.user_id as string)
      : [];

    const row = sql.exec(
      `INSERT INTO messages (id, client_id, author_id, author_login, author_avatar, body, ctx, mentions, reply_to, ts)
       VALUES (?, ?, 'system:github', 'GitHub', '', ?, ?, ?, NULL, ?) ON CONFLICT(author_id, client_id) DO NOTHING RETURNING *`,
      crypto.randomUUID(), e.key, body.value, JSON.stringify(ctx.value), JSON.stringify(mentions), now).toArray()[0];
    if (!row) return new Response(null, { status: 200 });                        // redelivery of something already posted
    this.broadcast({ t: "msg.new", message: this.rows([row])[0] });
    return new Response(null, { status: 200 });
  }

  private async upload(req: Request): Promise<Response> {
    const uid = req.headers.get("x-uploader") ?? "";
    if (!uid) return new Response("bad", { status: 400 });
    if (!this.isModUid(uid) && (this.banned(uid) || this.mutedUntil(uid) !== null)) return Response.json({ error: "muted" }, { status: 403 });
    let b = this.uploadBuckets.get(uid);
    if (!b) { b = new TokenBucket(10, 20 / 60, Date.now()); this.uploadBuckets.set(uid, b); }
    if (b.take(Date.now())) return Response.json({ error: "rate_limited" }, { status: 429 });
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.length || bytes.length > LIMITS.imageMax) return Response.json({ error: "too_large" }, { status: 413 });
    const info = sniffImage(bytes);
    if (!info) return Response.json({ error: "not_an_image" }, { status: 415 });
    if (!imageWithinLimits(info)) return Response.json({ error: "image_too_large_px" }, { status: 413 });
    const sql = this.ctx.storage.sql;
    const total = (sql.exec(`SELECT COALESCE(SUM(size), 0) AS n FROM images`).toArray()[0] as any).n as number;
    if (total + bytes.length > LIMITS.imageRoomMax) return Response.json({ error: "room_full" }, { status: 507 });
    const idBytes = crypto.getRandomValues(new Uint8Array(16));
    const id = [...idBytes].map((x) => x.toString(16).padStart(2, "0")).join("");
    sql.exec(`INSERT INTO images (id, uploader, mime, w, h, size, data, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, uid, info.mime, info.w, info.h, bytes.length, bytes, Date.now());
    return Response.json({ id, mime: info.mime, w: info.w, h: info.h, bytes: bytes.length });
  }

  // ---- revocation -------------------------------------------------------------------------
  private revoke(uid: string) {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO members (user_id, login, avatar, revoked_at) VALUES (?, '', '', ?) ON CONFLICT(user_id) DO UPDATE SET revoked_at = excluded.revoked_at`, uid, now);
    for (const w of this.socketsOfAny(uid)) this.closeWith(w, CLOSE.revoked, "access revoked");
    this.broadcast({ t: "presence.leave", user_id: uid });
  }
  private socketsOfAny(uid: string) { return this.ctx.getWebSockets().filter((w) => this.att(w)?.uid === uid); }

  // ---- alarms: hello timeout, presence grace, reauth, pruning -----------------------------------
  private async scheduleAlarm() {
    const sql = this.ctx.storage.sql;
    const times: number[] = [];
    for (const r of sql.exec(`SELECT at FROM leaves`).toArray() as any[]) times.push(r.at);
    for (const w of this.ctx.getWebSockets()) {
      const a = this.att(w); if (!a) continue;
      if (!a.hello) times.push(a.connectedAt + HELLO_TIMEOUT_MS);
      else times.push(a.reauthDeadline ?? a.authAt + REAUTH_AFTER_MS);
    }
    const np = sql.exec(`SELECT v FROM meta WHERE k = 'next_prune'`).toArray()[0] as any;
    times.push(np ? Number(np.v) : Date.now() + DAY);
    const next = Math.max(Math.min(...times), Date.now() + 250);
    await this.ctx.storage.setAlarm(next);
  }

  async alarm() {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    for (const w of this.ctx.getWebSockets()) {
      const a = this.att(w); if (!a) continue;
      if (!a.hello) { if (now - a.connectedAt >= HELLO_TIMEOUT_MS) this.closeWith(w, CLOSE.helloTimeout, "hello timeout"); continue; }
      if (a.reauthDeadline) { if (now >= a.reauthDeadline) this.closeWith(w, CLOSE.reauth, "reauth required"); }
      else if (now - a.authAt >= REAUTH_AFTER_MS) {
        a.reauthDeadline = now + REAUTH_GRACE_MS; w.serializeAttachment(a);
        this.send(w, { t: "reauth_required", deadline_ms: REAUTH_GRACE_MS });
      }
    }
    for (const r of sql.exec(`SELECT user_id FROM leaves WHERE at <= ?`, now).toArray() as any[]) {
      sql.exec(`DELETE FROM leaves WHERE user_id = ?`, r.user_id);
      if (!this.socketsOf(r.user_id).length) this.broadcast({ t: "presence.leave", user_id: r.user_id });
    }
    const np = sql.exec(`SELECT v FROM meta WHERE k = 'next_prune'`).toArray()[0] as any;
    if (!np || Number(np.v) <= now) {
      pruneRoom(sql, now);
      sql.exec(`INSERT INTO meta (k, v) VALUES ('next_prune', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, String(now + DAY));
    }
    await this.scheduleAlarm();
  }
}
