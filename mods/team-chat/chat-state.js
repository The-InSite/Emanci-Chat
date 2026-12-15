// Pure chat state + frame reducer. No Herdr imports, so it is unit-tested with node:test.

function setBlock(rs, b) { rs.blocks = [...rs.blocks.filter((x) => x.user_id !== b.user_id), b]; }

export const REPORT_LABEL = { spam: "Spam", abusive: "Abusive", private_info: "Private info", other: "Other" };

/** Open reports grouped by message, newest first: one card per message however many people flagged it. */
export function groupReports(reports) {
  const by = new Map();
  for (const r of reports) {
    const g = by.get(r.seq) ?? { seq: r.seq, target: r.target, target_id: r.target_id, excerpt: r.excerpt, ts: r.ts, reporters: [], reasons: [], ids: [] };
    g.reporters.push(r.reporter); if (!g.reasons.includes(r.reason)) g.reasons.push(r.reason); g.ids.push(r.id); g.ts = Math.max(g.ts, r.ts);
    by.set(r.seq, g);
  }
  return [...by.values()].sort((a, b) => b.ts - a.ts);
}

/** A moderation log row as a sentence. */
export function modLogText(e) {
  const t = e.target ? ` ${e.target}` : "";
  switch (e.action) {
    case "delete": return `${e.actor} deleted a message by${t}`;
    case "mute": return `${e.actor} muted${t}`;
    case "unmute": return `${e.actor} unmuted${t}`;
    case "remove": return `${e.actor} removed${t} from the room`;
    case "restore": return `${e.actor} let${t} back into the room`;
    case "dismiss_report": return `${e.actor} dismissed a report`;
    default: return `${e.actor}: ${e.action}${t}`;
  }
}

/** One line for the room about what a moderator just did. */
export function modEventText(f) {
  const who = f.target?.login ?? "someone", by = f.by ?? "a moderator";
  switch (f.action) {
    case "mute": return `${by} muted ${who}${f.until ? ` until ${new Date(f.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}`;
    case "unmute": return `${by} unmuted ${who}`;
    case "remove": return `${by} removed ${who} from the room`;
    case "restore": return `${by} let ${who} back into the room`;
    default: return `${by} moderated ${who}`;
  }
}
/** True while the server says you are muted (until 0 means until a moderator unmutes you). */
export const isMuted = (rs, now = Date.now()) => rs.me?.muted_until !== undefined && rs.me?.muted_until !== null && (rs.me.muted_until === 0 || rs.me.muted_until > now);
export const muteLabel = (until, now = Date.now()) => until ? `until ${new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}${until - now > 86_400_000 ? ` on ${new Date(until).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""}` : "until a moderator unmutes you";
/** The mute or removal currently in force for a person (moderators' view), or null. */
export const blockFor = (rs, uid, now = Date.now()) => rs.blocks.find((b) => b.user_id === uid && (b.kind === "ban" || b.until === 0 || b.until > now)) ?? null;

export function createRoomState() {
  return {
    status: "idle",          // idle | connecting | live | reconnecting | offline
    room: null,              // {id, kind, owner, repo}
    me: null,                // {user_id, login, avatar}
    messages: [],            // sorted by seq
    pending: [],             // [{client_id, body, ctx, state: "sending"|"failed", code?, retry_after_ms?, ts}]
    members: [],             // [{user_id, login, avatar, last_seen}] people who joined (from welcome)
    roster: null,            // [{user_id, login, avatar, last_seen|null, on_herdr}] GitHub team ∪ joined, from /rooms/roster
    online: new Map(),       // user_id -> presence
    typing: new Map(),       // user_id -> expiresAt (ms)
    headSeq: 0,
    lastReadSeq: 0,
    hasMore: false,
    loadingHistory: false,
    error: null,
    reports: [],             // moderators only: open reports, newest first
    modLog: null,            // moderators only: latest actions, loaded when the log is opened
    blocks: [],              // moderators only: [{user_id, login, kind: "mute"|"ban", until}] kept up to date by mod.event
  };
}

const bySeq = (a, b) => a.seq - b.seq;

function upsert(list, m) {
  const i = list.findIndex((x) => x.seq === m.seq);
  if (i >= 0) list[i] = m;
  else { list.push(m); if (list.length > 1 && list[list.length - 2].seq > m.seq) list.sort(bySeq); }
}

/** Number of messages from others after the read cursor. */
export function unreadCount(rs) {
  let n = 0;
  for (const m of rs.messages) if (m.seq > rs.lastReadSeq && m.author.user_id !== rs.me?.user_id && !m.deleted && (!m.system || mentionsMe(rs, m))) n++;
  return n;
}
export function mentionsMe(rs, m) { return Boolean(rs.me) && m.mentions.includes(rs.me.user_id) && m.author.user_id !== rs.me.user_id; }

/**
 * Apply one server frame. Mutates `rs`. Returns events for the UI layer:
 *   {type:"message", message, mention}  a new message from someone else
 *   {type:"closing", code, reason}
 */
export function applyFrame(rs, f, now = Date.now()) {
  const events = [];
  switch (f.t) {
    case "welcome": {
      rs.room = f.room; rs.me = f.me; rs.members = f.members; rs.headSeq = f.head_seq;
      rs.lastReadSeq = Math.max(rs.lastReadSeq, f.last_read_seq ?? 0);
      rs.online = new Map(f.online.map((p) => [p.user_id, p]));
      rs.typing.clear(); rs.error = null; rs.blocks = Array.isArray(f.blocks) ? f.blocks : []; rs.reports = Array.isArray(f.reports) ? f.reports : [];
      if (f.gap) { rs.messages = [...f.backlog].sort(bySeq); rs.hasMore = f.backlog.length >= 50; }
      else for (const m of f.backlog) upsert(rs.messages, m);
      // anything we queued while offline is resent by the caller; keep pending as is
      break;
    }
    case "msg.new": {
      const m = f.message;
      if (rs.messages.some((x) => x.seq === m.seq)) break;
      upsert(rs.messages, m);
      rs.headSeq = Math.max(rs.headSeq, m.seq);
      rs.pending = rs.pending.filter((p) => p.client_id !== m.client_id);
      rs.typing.delete(m.author.user_id);
      // GitHub activity (PRs, CI) only interrupts when it is about you; the rest just appears in the timeline.
      if (m.author.user_id !== rs.me?.user_id && (!m.system || mentionsMe(rs, m))) events.push({ type: "message", message: m, mention: mentionsMe(rs, m) });
      else rs.lastReadSeq = Math.max(rs.lastReadSeq, m.seq); // my own messages are read
      break;
    }
    case "msg.ack": {
      // the matching msg.new removes the pending entry; ack only guards the case it arrived first
      const p = rs.pending.find((x) => x.client_id === f.client_id);
      if (p) p.seq = f.seq;
      break;
    }
    case "msg.err": {
      const p = f.client_id ? rs.pending.find((x) => x.client_id === f.client_id) : null;
      if (p) { p.state = "failed"; p.code = f.code; p.retry_after_ms = f.retry_after_ms; }
      else rs.error = { code: f.code, retry_after_ms: f.retry_after_ms, at: now };
      if (f.code === "muted" && rs.me) rs.me.muted_until = Number.isInteger(f.until) ? f.until : 0;
      break;
    }
    case "report.ok": rs.error = { code: "reported", at: now }; break;
    case "report.new": if (f.report && !rs.reports.some((r) => r.id === f.report.id)) rs.reports = [f.report, ...rs.reports]; break;
    case "report.resolved": rs.reports = rs.reports.filter((r) => !(f.ids ?? []).includes(r.id)); break;
    case "mod.log": rs.modLog = Array.isArray(f.entries) ? f.entries : []; break;
    case "you.muted": if (rs.me) rs.me.muted_until = Number.isInteger(f.until) ? f.until : 0; events.push({ type: "mod", text: "A moderator muted you" }); break;
    case "you.unmuted": if (rs.me) delete rs.me.muted_until; events.push({ type: "mod", text: "A moderator unmuted you" }); break;
    case "mod.event": {
      const t = f.target ?? {};
      if (f.action === "mute") setBlock(rs, { user_id: t.user_id, login: t.login, kind: "mute", until: f.until ?? 0 });
      else if (f.action === "remove") setBlock(rs, { user_id: t.user_id, login: t.login, kind: "ban", until: 0 });
      else rs.blocks = rs.blocks.filter((b) => !(b.user_id === t.user_id && b.kind === (f.action === "unmute" ? "mute" : "ban")));
      events.push({ type: "mod", text: modEventText(f) });
      break;
    }
    case "msg.edited": { const m = rs.messages.find((x) => x.seq === f.seq); if (m) { m.body = f.body; m.edited_at = f.edited_at; if (Array.isArray(f.mentions)) m.mentions = f.mentions; } break; }
    case "reaction": { const m = rs.messages.find((x) => x.seq === f.seq); if (m) applyReaction(m, f.user_id, f.emoji, f.on); break; }
    case "msg.deleted": { const m = rs.messages.find((x) => x.seq === f.seq); if (m) { m.deleted = true; m.body = ""; m.ctx = []; if (typeof f.by === "string") m.deleted_by = f.by; } break; }
    case "presence.join": case "presence.update": rs.online.set(f.user_id, { user_id: f.user_id, login: f.login, avatar: f.avatar, status: f.status, branch: f.branch, since: f.since });
      if (!rs.members.some((m) => m.user_id === f.user_id)) rs.members.push({ user_id: f.user_id, login: f.login, avatar: f.avatar, last_seen: now });
      break;
    case "presence.leave": rs.online.delete(f.user_id); rs.typing.delete(f.user_id); break;
    case "typing": if (f.on) rs.typing.set(f.user_id, now + 8000); else rs.typing.delete(f.user_id); break;
    case "history.page": {
      rs.loadingHistory = false; rs.hasMore = f.has_more;
      for (const m of f.messages) upsert(rs.messages, m);
      break;
    }
    case "closing": events.push({ type: "closing", code: f.code, reason: f.reason }); break;
    default: break; // pong, reauth_required (handled by the connection), unknown frames are ignored
  }
  return events;
}

/** Who is typing right now (logins), excluding me. */
export function typingNames(rs, now = Date.now()) {
  const out = [];
  for (const [uid, until] of rs.typing) {
    if (until <= now) { rs.typing.delete(uid); continue; }
    const p = rs.online.get(uid) ?? rs.members.find((m) => m.user_id === uid);
    if (p && uid !== rs.me?.user_id) out.push(p.login);
  }
  return out;
}

export function typingLabel(names) {
  if (!names.length) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return "Several people are typing…";
}

/** Online = connected now. Offline = the rest of the GitHub team (roster) or, failing that, people who joined before. */
export function peopleLists(rs) {
  const online = [...rs.online.values()].sort((a, b) => (a.user_id === rs.me?.user_id) - (b.user_id === rs.me?.user_id) || a.login.localeCompare(b.login));
  const joined = new Map(rs.members.map((m) => [m.user_id, m.last_seen]));
  const base = rs.roster ?? rs.members.map((m) => ({ ...m, on_herdr: true }));
  const offline = base.filter((m) => !rs.online.has(m.user_id) && m.login)
    .map((m) => ({ ...m, last_seen: Math.max(m.last_seen ?? 0, joined.get(m.user_id) ?? 0) || null }))
    .sort((a, b) => (b.last_seen ?? -1) - (a.last_seen ?? -1) || a.login.localeCompare(b.login));
  return { online, offline };
}

/** "5m ago", "3d ago"; null/0 → "not on Herdr yet". */
export function seenLabel(ts, now = Date.now()) {
  if (!ts) return "not on Herdr yet";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "seen just now";
  if (s < 3600) return `seen ${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `seen ${Math.floor(s / 3600)}h ago`;
  return `seen ${Math.floor(s / 86400)}d ago`;
}

/** Recent-rooms list (most recent first, de-duplicated, capped). */
export function pushRecent(list, target, now = Date.now(), cap = 8) {
  const key = (t) => `${t.owner}/${t.repo}`.toLowerCase();
  return [{ owner: target.owner, repo: target.repo, at: now }, ...list.filter((t) => key(t) !== key(target))].slice(0, cap);
}

export function queueSend(rs, { client_id, body, ctx = [], reply_to }, now = Date.now()) {
  rs.pending.push({ client_id, body, ctx, reply_to, state: "sending", ts: now });
}

export function reconnectDelay(attempt, rand = Math.random) {
  const base = Math.min(30_000, 500 * 2 ** attempt);
  return Math.round(base * (0.7 + 0.6 * rand()));
}

/** What to do after a socket ended, given the last `closing` code seen (if any). */
export function nextAction(code) {
  if (code === 4403) return "revoked";
  if (code === 4410) return "removed";
  if (code === 4426) return "outdated";
  if (code === 4401 || code === 4409) return "retry_now";
  return "backoff";
}

/** Notification policy (pure). mode: "mentions" | "all" | "mute". */
export function shouldNotify({ mention, mode, focused, atBottom, dndUntil }, now = Date.now()) {
  if (dndUntil && now < dndUntil) return "none";
  if (focused && atBottom) return "none";
  if (mode === "mute") return mention ? "toast" : "none";
  if (mode === "all") return mention ? "toast+sound" : "toast";
  return mention ? "toast+sound" : "none";
}

/** Rows for the profile card: only the fields that exist. [label, value] */
export function profileLines(p, now = Date.now()) {
  const rows = [];
  if (p.company) rows.push(["Company", p.company]);
  if (p.location) rows.push(["Location", p.location]);
  if (p.blog) rows.push(["Website", p.blog.replace(/^https:\/\//, "").replace(/\/$/, "")]);
  rows.push(["Followers", String(p.followers ?? 0)], ["Repos", String(p.public_repos ?? 0)]);
  if (p.joined_github) rows.push(["On GitHub", `since ${p.joined_github.slice(0, 4)}`]);
  rows.push(["On Herdr", p.on_herdr ? seenLabel(p.last_seen, now).replace(/^seen /, "last ") : "not yet"]);
  return rows;
}

/** Set or clear one user's reaction on a message (idempotent; drops empty emoji entries). */
export function applyReaction(m, userId, emoji, on) {
  const r = (m.reactions ??= {});
  const list = r[emoji] ?? [];
  const has = list.includes(userId);
  if (on && !has) r[emoji] = [...list, userId];
  else if (!on && has) { const next = list.filter((u) => u !== userId); if (next.length) r[emoji] = next; else delete r[emoji]; }
  if (!Object.keys(r).length) delete m.reactions;
}

/** Chips to draw under a message, in the fixed emoji order. */
export function reactionChips(m, meId, order) {
  return order.filter((e) => m.reactions?.[e]?.length).map((e) => ({ emoji: e, count: m.reactions[e].length, mine: m.reactions[e].includes(meId) }));
}

export const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;   // mirrors the server

/** Can this user still edit the message? Text only (a picture alone has nothing to edit), inside the window. */
export function canEdit(m, meId, now = Date.now()) {
  return Boolean(meId) && m.seq != null && !m.deleted && m.author.user_id === meId && Boolean(m.body) && now - m.ts <= EDIT_WINDOW_MS;
}
/** Your own messages, or anyone's when the server says you moderate this room (GitHub maintainers and admins). */
export const canDelete = (m, meId, isMod = false) => Boolean(meId) && m.seq != null && !m.deleted && (m.author.user_id === meId || isMod === true);

/** The newest message the user can still edit, for "press Up to edit the last message". */
export function lastEditable(messages, meId, now = Date.now()) {
  for (let i = messages.length - 1; i >= 0; i--) if (canEdit(messages[i], meId, now)) return messages[i];
  return null;
}

export const GH_MODES = ["all", "mine", "off"];
/** Should a message appear in the timeline under the user's "GitHub activity" setting? */
export function showMessage(m, mode, meId) {
  if (!m.system || mode === "all") return true;
  return mode === "mine" && Boolean(meId) && (m.mentions ?? []).includes(meId);
}

/**
 * Sample GitHub activity shaped exactly like the server's system messages, for `/demo`.
 * Local only: never sent anywhere. `mentionsMe` rows exercise the toast + sound path.
 */
export function demoEvents(meId, owner, repo, now = Date.now()) {
  const sys = (i, body, mentionsMe, ctx) => ({
    seq: `demo${i}`, id: `demo${i}`, client_id: `demo${i}`, author: { user_id: "system:github", login: "GitHub", avatar: "" }, system: true, demo: true,
    body, ctx, mentions: mentionsMe ? [meId] : [], ts: now + i,
  });
  const pr = { kind: "pr", number: 244, url: `https://github.com/${owner}/${repo}/pull/244`, title: "Demo pull request" };
  return [
    sys(1, "bob opened a pull request", false, [pr]),
    sys(2, "bob requested a review from you", true, [pr]),
    sys(3, "✗ Checks failed on a pull request", true, [pr]),
    sys(4, "✓ Checks are passing again on a pull request", true, [pr]),
    sys(5, "carol approved a pull request", true, [pr]),
    sys(6, "✗ Checks failed on main", false, [{ kind: "branch", name: "main", sha7: "abc1234" }]),
  ];
}
