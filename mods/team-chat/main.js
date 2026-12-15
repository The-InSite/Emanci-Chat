// Emanci Chat — live view. Layout and states follow DESIGN.md §1; API notes in docs/spike.md.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, ScrollHandle, TextView } from "gpui-base";
import { theme, closeOverlay, openOverlay, run, layout, layouts, props, checking, focused, spaces, exec, notify, playSound, setBadge, appHome, readTextFile, writeTextFile, settings, pickFiles, hc, window as appWindow } from "herdr";
import { detectRoom, roomKey } from "./remote.js";
import { Api } from "./api.js";
import { AvatarCache } from "./avatars.js";
import { ImageStore, MAX_STAGED, fit, humanSize, mimeOf, normalizeImage, clipboardImage } from "./images.js";
import { parseCommand, parseFileArg, sliceLines, extractRefs, RefCache, tailLines, headLines, fenced, splitFences, findSecrets, plainTrackedFile } from "./refs.js";
import { mentionQuery, rankCandidates, mentionEdit } from "./mention.js";
import { Connection } from "./connection.js";
import { SIZES, withDock, hasDock, DOCK_ID, DOCK_LAYOUT, SAFE_SPOT } from "./dock.js";
import { curlGuard, isFetchableUrl, isImageId, isDeviceUri, isGithubUrl, openGithub } from "./net-safe.js";
import { inviteTeammate, inviteOwner } from "./invite.js";
import { SharedStore } from "./store.js";
import { DEFAULTS, loadConfig } from "./config.js";
import { isMuted, muteLabel, blockFor, groupReports, modLogText, REPORT_LABEL, createRoomState, applyFrame, unreadCount, typingNames, typingLabel, peopleLists, queueSend, shouldNotify, seenLabel, pushRecent, profileLines, applyReaction, reactionChips, canEdit, canDelete, lastEditable, showMessage, GH_MODES, demoEvents } from "./chat-state.js";
import { prepareMarkdown, linkRefs } from "./markdown.js";
import { LIMITS, REACTIONS, REPORT_REASONS } from "./protocol.js";

const HEADER_H = 40;
const SIDEBAR_W = 200;
const PROFILE_W = 260;
const STATUS_LABEL = { active: "Online", away: "Away", busy: "Busy", invisible: "Offline" };
const statusColor = (t, s) => (s === "busy" ? t.blocked : s === "away" ? t.working : s === "invisible" ? t.dim : t.done);
const loadGhMode = (st) => { const v = st.getItem("chat.gh"); return GH_MODES.includes(v) ? v : "all"; };
const loadStatus = (st) => { const v = st.getItem("chat.status"); return ["active", "away", "busy", "invisible"].includes(v) ? v : "active"; };
const GH_LABEL = { all: "All", mine: "Only about me", off: "Hidden" };
const AVATAR = 28;
const MAX_RENDERED = 300;
const HUES = ["#8e5bd9", "#2c8a6b", "#d9822b", "#2b7bd9", "#c2477a", "#3f9aa8", "#8a8f2a", "#b5533c"];

const hue = (login) => { let h = 0; for (const c of login) h = (h * 31 + c.charCodeAt(0)) >>> 0; return HUES[h % HUES.length]; };
const uuid = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === "x" ? r : (r & 3) | 8).toString(16); });
const two = (n) => String(n).padStart(2, "0");
const timeOf = (ts) => { const d = new Date(ts); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const dayOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const dayLabel = (ts, now = Date.now()) => { const k = dayOf(ts); return k === dayOf(now) ? "Today" : k === dayOf(now - 86_400_000) ? "Yesterday" : k; };
const safeUrl = (u) => typeof u === "string" && /^https:\/\/github\.com\//.test(u);

export default class TeamChat extends View {
  init(_props, cx) {
    this.cfg = { ...DEFAULTS };
    // One file for every copy (window, resized window, dock): Herdr's localStorage is separate per props.
    this.store = new SharedStore({ path: `${appHome()}/data/team-chat/shared.json`, read: (p) => readTextFile(p), write: (p, t, e) => writeTextFile(p, t, e), secure: (p) => exec("chmod", ["600", p]).catch(() => {}) });  // holds the sign-in tokens: owner-only
    this.api = new Api(this.store, () => this.cfg.serverUrl);
    this.avatarDirty = false; this.profile = null; this.mention = null;
    this.hoverSeq = null; this.pickerSeq = null; this.replyTo = null; this.editing = null; this.confirmDeleteSeq = null; this.confirmRemove = null; this.reportSeq = null; this.modPane = null; this.ghMode = "all"; this.docked = !props()?.overlay; this.demoMsgs = []; this.review = null; this.expandedCode = new Set(); this.copiedKey = null;
    this.status = "active"; this.statusMenu = false; this.staged = []; this.sending = false;
    const imgDir = `${appHome()}/mods/team-chat/images`;
    this.imgDir = imgDir;
    this.images = new ImageStore({
      run: (cmd, args) => exec(cmd, args, { timeout: 40_000 }).catch(() => ({ code: 1, stdout: "" })),
      dir: imgDir, rel: "mods/team-chat/images",
      getUrl: async (target, id) => (await this.api.imageUrl(target ?? this.target, id)).url,
      onChange: () => { this.avatarDirty = true; },
    });
    this.refs = new RefCache({
      run: (cmd, args) => exec(cmd, args, { timeout: 15_000 }).catch(() => ({ code: 1, stdout: "" })),
      onChange: () => { this.avatarDirty = true; },
    });
    this.avatars = new AvatarCache({
      run: (cmd, args) => exec(cmd, args, { timeout: 20_000 }).catch(() => ({ code: 1 })),
      dir: `${appHome()}/mods/team-chat/avatars`, rel: "mods/team-chat/avatars",
      onChange: () => { this.avatarDirty = true; },
    });
    this.phase = "boot";            // boot | no_space | not_a_repo | no_remote | unsupported_host | signed_out | auth_device | auth_error | room | no_access | app_not_installed | outdated | revoked
    this.target = null; this.conn = null; this.rs = createRoomState();
    this.device = null; this.authError = null; this.installUrl = null;
    this.lastKey = null; this.pinned = false; this.switcherOpen = false; this.note = null; this.rosterAt = 0; this.stick = true; this.unreadFrom = null; this.sidebarOpen = true; this.inviteCopied = false;
    this.inputFocused = false; this.lastTyping = 0; this.lastBadge = null; this.lastReadSent = 0; this.copied = false;

    this.draft = TextareaState.new({ placeholder: "Message…", rows: 1 });
    this.draft.set_auto_grow(1, 6);
    this.draft.on("submit", (_e, cx) => { if (this.mention) this.acceptMention(cx); else this.send(cx); });
    this.draft.on("change", (_e, cx) => { this.onDraftChange(); if (this.requestRender) { this.requestRender = false; cx.notify(); } });
    this.draft.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.draft.on("paste_other", (_e, cx) => this.pasteImage(cx));
    if (!checking()) exec("find", [imgDir, "-type", "f", "-mtime", "+14", "-delete"]).catch(() => {});   // cached/staged pictures expire after two weeks
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();

    if (checking()) { this.phase = "signed_out"; return; } // no network, timers or focus during `herdr-app check`

    cx.spawn(async (cx) => {
      await this.store.load();
      this.migrateStorage();
      this.ghMode = loadGhMode(this.store); this.status = loadStatus(this.store);
      this.cfg = await loadConfig();
      if (!this.cfg.serverUrl) { this.phase = "no_server"; cx.notify(); return; }
      let dockedElsewhere = false;
      try { dockedElsewhere = !this.docked && hasDock(layout()); } catch { /* no layout info */ }
      if (dockedElsewhere) { this.phase = "docked_elsewhere"; cx.notify(); return; }   // the dock owns the session; two live copies would fight over token rotation
      const pin = this.savedPin();
      if (pin) { this.pinned = true; this.openRoom({ kind: "repo", owner: pin.owner, repo: pin.repo }, cx); }   // Pinned stays pinned
      else this.detect(cx, true);
      cx.notify();
    });
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.timer.after(400, () => this.draft.focus());
  }

  /** First run after this change: bring over what this copy kept in the old per-props localStorage. */
  migrateStorage() {
    for (const k of ["chat.session", "chat.recent", "chat.status", "chat.gh", "chat.pin"]) {
      try { if (this.store.getItem(k) === null) { const v = localStorage.getItem(k); if (v !== null) this.store.setItem(k, v); } } catch { /* nothing to bring */ }
    }
  }

  async close() { this.stopConn(); setBadge(null); }

  // ---- room detection ---------------------------------------------------------------------
  contextKey() {
    const f = focused();
    const all = spaces();
    const sp = all.find((s) => s.id === f?.space) ?? all.find((s) => s.active);
    if (!sp) return { key: "none" };
    const cwd = f?.cwd || sp.folder;
    return { key: `${sp.machine}|${cwd}`, cwd, spaceFolder: sp.folder, machine: sp.machine ?? null, branch: sp.branch };
  }

  recent() { try { return JSON.parse(this.store.getItem("chat.recent") ?? "[]"); } catch { return []; } }
  saveRecent(target) { try { this.store.setItem("chat.recent", JSON.stringify(pushRecent(this.recent(), target))); } catch { /* storage full: not critical */ } }
  lastRoom() { return this.recent()[0] ?? null; }

  detect(cx, force = false) {
    if (this.pinned && !force) return;
    const c = this.contextKey();
    if (!force && c.key === this.lastKey) return;
    this.lastKey = c.key;
    // No repo here (or no space): stay in the room we were in, falling back to the last one used.
    const sticky = (why) => {
      this.note = why;
      if (this.target) { cx.notify(); return; }
      const last = this.lastRoom();
      if (last) { this.openRoom({ kind: "repo", owner: last.owner, repo: last.repo }, cx); cx.notify(); return; }
      this.stopConn(); this.phase = why === "no space" ? "no_space" : this.pendingPhase ?? "not_a_repo"; cx.notify();
    };
    if (c.key === "none") { this.pendingPhase = "no_space"; sticky("no space"); return; }
    cx.spawn(async (cx) => {
      let r = await detectRoom(exec, c.cwd, c.machine);
      // The focused pane may have wandered out of the space's repo; the space folder is the fallback.
      if (r.status !== "ok" && c.spaceFolder && c.spaceFolder !== c.cwd) {
        const r2 = await detectRoom(exec, c.spaceFolder, c.machine);
        if (r2.status === "ok") r = r2;
      }
      if (this.lastKey !== c.key) return; // user moved on while git ran
      if (r.status !== "ok") { this.pendingPhase = r.status; sticky(c.cwd ? `${c.cwd.split("/").filter(Boolean).pop() ?? c.cwd} isn't a repo with a GitHub remote` : "no repo here"); return; }
      this.note = null;
      const same = this.target && roomKey({ owner: this.target.owner, repo: this.target.repo }) === roomKey(r.remote);
      if (same && this.conn) return;
      this.openRoom({ kind: "repo", owner: r.remote.owner, repo: r.remote.repo }, cx);
      cx.notify();
    });
  }

  /** Pinned/Following is a user setting: it survives Dock/Undock and restarts, so it lives in the shared store. */
  setPinned(on) {
    this.pinned = on;
    if (on && this.target) this.store.setItem("chat.pin", JSON.stringify({ owner: this.target.owner, repo: this.target.repo }));
    else this.store.removeItem("chat.pin");
  }

  savedPin() {
    try { const p = JSON.parse(this.store.getItem("chat.pin") ?? "null"); return p && typeof p.owner === "string" && typeof p.repo === "string" ? p : null; } catch { return null; }
  }

  stopConn() { this.conn?.stop(); this.conn = null; }

  openRoom(target, cx) {
    this.stopConn();
    this.target = target; this.rs = createRoomState(); this.unreadFrom = null; this.stick = true; this.rosterAt = 0;
    this.saveRecent(target); this.profile = null; this.demoMsgs = []; this.hoverSeq = null; this.pickerSeq = null; this.replyTo = null; this.editing = null; this.confirmDeleteSeq = null;
    if (!this.api.hasSession()) { this.phase = "signed_out"; return; }
    this.phase = "room"; this.rs.status = "connecting";
    this.conn = new Connection({
      api: this.api, target,
      onFrame: (f, cx) => this.onFrame(f, cx),
      onStatus: (s, cx) => { this.rs.status = s; cx.notify(); },
      onFatal: (kind, err, cx) => this.onFatal(kind, err, cx),
      getLastSeq: () => this.rs.headSeq,
      getPresence: () => ({ status: this.status, ...(this.cfg.sharePresenceBranch && this.contextKey().branch ? { branch: this.contextKey().branch } : {}) }),
    });
    this.conn.start(cx);
    this.loadRoster(cx);
  }

  loadRoster(cx) {
    const target = this.target; const rs = this.rs;
    if (!target || !this.api.hasSession()) return;
    this.rosterAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const r = await this.api.roster(target);
        if (this.rs !== rs) return; // switched rooms meanwhile
        rs.roster = r.members; cx.notify();
      } catch { /* roster is a nicety; the live presence list still works */ }
    });
  }

  onFatal(kind, err, cx) {
    this.stopConn();
    if (kind === "signed_out") { this.phase = "signed_out"; }
    else if (kind === "no_access" || kind === "revoked") { this.phase = kind === "revoked" ? "revoked" : "no_access"; this.rs = createRoomState(); }
    else if (kind === "app_not_installed") { this.phase = "app_not_installed"; this.installUrl = err?.extra?.install_url ?? null; }
    else if (kind === "outdated") this.phase = "outdated";
    else if (kind === "removed") { this.phase = "removed"; this.rs = createRoomState(); }
    cx.notify();
  }

  // ---- incoming frames -------------------------------------------------------------------
  onFrame(f, cx) {
    const wasBottom = this.atBottom();
    const first = f.t === "welcome" && this.rs.messages.length === 0;
    const events = applyFrame(this.rs, f);
    if (f.t === "welcome") {
      if (first || f.gap) this.unreadFrom = this.rs.lastReadSeq;
      this.stick = true;
      for (const p of this.rs.pending) if (p.state === "sending") this.sendFrame(p); // resend queued sends (idempotent)
    }
    for (const ev of events) {
      if (ev.type === "message") {
        if (wasBottom) this.stick = true;
        this.maybeNotify(ev);
      }
    }
    if (f.t === "msg.new" && wasBottom && this.inputFocused) this.markRead();
    cx.notify();
  }

  maybeNotify(ev, force = false) {
    const m = ev.message;
    const verdict = shouldNotify({ mention: ev.mention, mode: this.cfg.notifyMode, focused: !force && this.inputFocused && (appWindow()?.visible ?? true), atBottom: force ? false : this.atBottom(), dndUntil: this.status === "busy" ? Infinity : undefined });
    if (verdict === "none") return;
    // No click action: this mod only runs while its window is open, and mod.open would toggle it closed.
    notify({ title: `${m.author.login} in ${this.rs.room?.owner ?? ""}${this.rs.room?.repo ? "/" + this.rs.room.repo : ""}`, body: m.body.slice(0, 200), level: "info", timeout: 6000 });
    if (verdict === "toast+sound") { try { playSound("done"); } catch { /* sound is optional */ } }
  }

  atBottom() {
    try {
      const o = this.scroll.offset(), v = this.scroll.viewport_size(), c = this.scroll.content_size();
      return v.height === 0 || o.y + v.height >= c.height - 1;
    } catch { return true; }
  }

  markRead() {
    if (this.rs.headSeq > this.rs.lastReadSeq) {
      this.rs.lastReadSeq = this.rs.headSeq;
      if (Date.now() - this.lastReadSent > 1000) { this.lastReadSent = Date.now(); this.conn?.send({ t: "read", seq: this.rs.headSeq }); }
    }
  }

  tick(cx) {
    const now = Date.now();
    if (this.avatarDirty) { this.avatarDirty = false; cx.notify(); }
    this.detect(cx);
    if (this.phase === "room" && this.conn && this.rs.status === "live" && now - this.rosterAt > 60_000) this.loadRoster(cx);
    if (this.phase === "room" && this.conn) {
      this.conn.tick(now, cx);
      if (this.inputFocused && this.atBottom() && this.rs.headSeq > this.rs.lastReadSeq) { this.markRead(); cx.notify(); }
      if (this.rs.typing.size) cx.notify();                       // lets "is typing" expire
      if (this.rs.error && now - this.rs.error.at > 5000) { this.rs.error = null; cx.notify(); }
      const unread = unreadCount(this.rs);
      const badge = unread > 0 && !(this.inputFocused && this.atBottom()) ? String(Math.min(unread, 99)) : null;
      if (badge !== this.lastBadge) { this.lastBadge = badge; setBadge(badge); }
    }
  }

  // ---- outgoing --------------------------------------------------------------------------
  sendFrame(p) { return this.conn?.send({ t: "msg.send", client_id: p.client_id, body: p.body, ...(p.ctx.length ? { ctx: p.ctx } : {}), ...(p.reply_to ? { reply_to: p.reply_to } : {}) }) ?? false; }

  send(cx) {
    if (this.phase !== "room" || this.sending) return;
    if (isMuted(this.rs)) { this.rs.error = { code: "muted", at: Date.now(), until: this.rs.me.muted_until }; cx.notify(); return; }
    if (this.editing) return this.submitEdit(cx);
    const text = this.draft.value().trim();
    if (!text && !this.staged.length) return;
    const cmd = text ? parseCommand(text) : null;
    if (cmd?.cmd === "demo") { this.runDemo(cx); return; }
    if (cmd?.cmd === "center") { this.draft.set_value(""); if (!this.docked) this.openWindow(SAFE_SPOT); cx.notify(); return; }
    if (cmd?.cmd === "term" || cmd?.cmd === "code") { this.prepareCode(cmd, cx); return; }
    if (!cmd && !this.staged.length) return this.dispatch(text, [], cx);              // plain text: no waiting
    if (cmd?.cmd === "branch" && !this.contextKey().branch) { this.fail("no_branch", cx); return; }
    this.sending = true; this.rs.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        let body = text; const ctx = [];
        if (cmd?.cmd === "branch") { ctx.push({ kind: "branch", name: this.contextKey().branch }); body = cmd.rest || "Working on this branch"; }
        else if (cmd) {                                                                // /pr and /file look at the focused terminal's repo
          const r = cmd.cmd === "pr" ? await this.prAttachment() : await this.fileAttachment(cmd.arg);
          if (r.error) { this.fail(r.error, cx); return; }
          ctx.push(r.att); body = cmd.rest || (cmd.cmd === "pr" ? `PR #${r.att.number}` : `${r.att.path}:${r.att.line}`);
        }
        if (this.staged.length) {
          if (ctx.length + this.staged.length > LIMITS.ctxMax) { this.fail("too_many", cx); return; }
          const up = await this.uploadStaged();
          if (up.error) { this.fail(up.error, cx); return; }
          ctx.push(...up.items);
        }
        this.dispatch(body, ctx, cx);
      } finally { this.sending = false; cx.notify(); }
    });
  }

  // ---- images: staging (paste / pick), upload at send time ----------------------------------------
  async stageFile(src) {
    if (this.staged.length >= MAX_STAGED) return { error: "too_many" };
    const run = (cmd, args) => exec(cmd, args, { timeout: 40_000 }).catch(() => ({ code: 1, stdout: "" }));
    await run("mkdir", ["-p", this.imgDir]);
    const name = `stage-${uuid().slice(0, 8)}`;
    const r = await normalizeImage(run, src, `${this.imgDir}/${name}`);
    if (r.error) return r;
    this.staged.push({ name, file: r.file, ext: r.ext, size: r.size, w: r.w, h: r.h, rel: `mods/team-chat/images/${name}.${r.ext}` });
    return {};
  }

  pasteImage(cx) {
    if (this.phase !== "room") return;
    cx.spawn(async (cx) => {
      const run = (cmd, args) => exec(cmd, args, { timeout: 15_000 }).catch(() => ({ code: 1, stdout: "" }));
      await run("mkdir", ["-p", this.imgDir]);
      const tmp = `${this.imgDir}/clip-${uuid().slice(0, 8)}`;
      const c = await clipboardImage(run, tmp);
      if (c.error) { this.fail(c.error, cx); return; }
      const r = await this.stageFile(c.file);
      if (c.file.startsWith(this.imgDir)) await run("rm", ["-f", c.file]);
      if (r.error) this.fail(r.error, cx); else { this.rs.error = null; cx.notify(); }
    });
  }

  pickImages(cx) {
    if (this.phase !== "room") return;
    cx.spawn(async (cx) => {
      const files = await pickFiles({ prompt: "Attach images", multiple: true }).catch(() => null);
      for (const f of files ?? []) {
        const r = await this.stageFile(f);
        if (r.error) { this.fail(r.error, cx); break; }
      }
      cx.notify(); this.draft.focus();
    });
  }

  unstage(name, cx) {
    const g = this.staged.find((x) => x.name === name); if (!g) return;
    this.staged = this.staged.filter((x) => x.name !== name);
    exec("rm", ["-f", g.file]).catch(() => {});
    cx.notify();
  }

  /** Upload each staged picture through a signed URL; on success the staged file becomes the local cache copy. */
  async uploadStaged() {
    const items = [];
    for (const g of this.staged) {
      let up;
      try { up = (await this.api.imageUpload(this.target)).url; } catch { return { error: "upload_failed" }; }
      if (!isFetchableUrl(up)) return { error: "upload_failed" };               // the URL comes from the server: https only
      const r = await exec("curl", ["-fsS", ...curlGuard(up), "-m", "60", "-X", "POST", "-H", `Content-Type: ${mimeOf(g.ext)}`, "--data-binary", `@${g.file}`, up], { timeout: 70_000 }).catch(() => null);
      let j = null; try { j = r && r.code === 0 ? JSON.parse(r.stdout) : null; } catch { /* not json */ }
      if (!isImageId(j?.id)) return { error: r?.stderr?.includes("429") ? "rate_limited" : "upload_failed" };   // the id becomes a file name: never trust it blindly
      await exec("mv", ["-f", g.file, `${this.imgDir}/${j.id}.${g.ext}`]).catch(() => {});
      const att = { kind: "image", id: j.id, mime: j.mime, w: j.w, h: j.h, bytes: j.bytes };
      this.images.markLocal(att); items.push(att);
    }
    this.staged = [];
    return { items };
  }

  /** /term [n] [text] and /code [text]: build a code block in the composer for the user to review — never sent straight away. */
  prepareCode(cmd, cx) {
    this.rs.error = null;
    const put = (text, intro, note) => {
      this.draft.set_value(`${intro ? intro + "\n" : ""}${fenced(text)}`);
      this.review = { warnings: findSecrets(text), note }; this.draft.focus(); cx.notify();
    };
    if (cmd.cmd === "code") {
      const clip = cx.read_from_clipboard();
      if (!clip || !clip.trim()) { this.fail("no_clip_text", cx); return; }
      const h = headLines(clip);
      put(h.text, cmd.rest, h.cut ? "Clipboard text was cut to fit the 4000-character limit" : "Code block from your clipboard");
      return;
    }
    const f = focused(); const c = this.contextKey();
    if (!f?.terminal) { this.fail("no_terminal", cx); return; }
    const n = Math.min(200, Math.max(1, Number(cmd.arg) || 25));
    this.sending = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["read", c.machine ? `${c.machine}/${f.terminal}` : f.terminal, "--lines", String(n + 60)]).catch(() => null);
        if (!r || r.code !== 0 || !r.stdout.trim()) { this.fail("no_terminal", cx); return; }
        const t = tailLines(r.stdout, n);
        if (!t.text.trim()) { this.fail("no_terminal", cx); return; }
        put(t.text, cmd.rest, `Last ${t.lines} line${t.lines === 1 ? "" : "s"} of the focused terminal${t.cut ? " (earlier lines cut)" : ""}`);
      } finally { this.sending = false; cx.notify(); }
    });
  }

  openWindow(at) {
    const [width, height] = SIZES.normal.window;
    openOverlay({ mod: "team-chat", kind: "window", key: "team-chat", keep: true, width, height, ...(at ? { at } : {}) });
  }

  /** Move the chat into a layout column (a personal copy of the layout; the original is never edited). */
  dock(cx) {
    this.dockError = null; this.docking = true; cx.notify();
    const file = `${appHome()}/layouts/${DOCK_LAYOUT}.json`;
    const fail = (msg, cx) => { this.docking = false; this.dockError = msg; cx.notify(); };
    cx.spawn(async (cx) => {
      try {
        const read = async () => { try { const t = await readTextFile(file); return t ? JSON.parse(t) : null; } catch { return null; } };
        let tree = await read();
        if (!tree) {                                                     // first time: make the personal copy of `main`
          run("layout.clone", { name: "main", as: DOCK_LAYOUT });
          for (let i = 0; i < 10 && !tree; i++) { await new Promise((res) => cx.timer.after(300, () => res())); tree = await read(); }
        }
        if (!tree) return fail("Couldn't create the docked layout — chat stays a window", cx);
        if (!hasDock(tree)) {
          const next = withDock(tree, SIZES.normal.dock);
          if (!next) { run("layout.switch", { name: "main" }); return fail("This layout can't be extended — chat stays a window", cx); }
          run("layout.set", { layout: next });
          await new Promise((res) => cx.timer.after(600, () => res()));
          if (!hasDock(await read())) { run("layout.switch", { name: "main" }); return fail("Herdr didn't accept the docked layout — chat stays a window", cx); }
        }
        run("layout.switch", { name: DOCK_LAYOUT });
        await new Promise((res) => cx.timer.after(400, () => res()));
        this.docking = false;
        closeOverlay(props()?.overlay);                                  // only now: the docked copy is in place
      } catch { fail("Couldn't dock — chat stays a window", cx); }
    });
  }

  undock() { run("layout.switch", { name: "main" }); }

  /** /demo: replay sample GitHub activity locally (nothing is sent) so notifications can be seen. */
  runDemo(cx) {
    const me = this.rs.me?.user_id; const room = this.rs.room;
    this.draft.set_value("");
    if (!me || !room?.owner || !room?.repo) { this.fail("no_room", cx); return; }
    this.demoMsgs = []; const events = demoEvents(me, room.owner, room.repo);
    cx.spawn(async (cx) => {
      for (const m of events) {
        await new Promise((res) => cx.timer.after(m.seq === "demo1" ? 300 : 2200, () => res()));
        if (this.rs.room?.id !== room.id) return;                         // switched rooms: stop
        this.demoMsgs.push(m); this.stick = true;
        const mention = m.mentions.includes(me);
        if (mention) this.maybeNotify({ message: m, mention: true }, true);   // same toast/sound path as a real event
        cx.notify();
      }
    });
  }

  fail(code, cx) { this.rs.error = { code, at: Date.now() }; cx.notify(); }

  dispatch(body, ctx, cx) {
    if ([...body].length > LIMITS.bodyMax) { this.fail("body_too_long", cx); return; }
    const p = { client_id: uuid(), body, ctx, reply_to: this.replyTo?.seq };
    this.replyTo = null;
    queueSend(this.rs, p);
    this.sendFrame(this.rs.pending[this.rs.pending.length - 1]);
    this.conn?.send({ t: "typing", on: false }); this.lastTyping = 0;
    this.draft.set_value(""); this.review = null;
    this.stick = true;
    cx.notify();
  }

  /** Folders git/gh may run in: the focused pane's, then the space's (the focused pane can be anywhere). */
  cmdFolders() {
    const c = this.contextKey(); const out = [];
    for (const cwd of [c.cwd, c.spaceFolder]) if (cwd && !out.some((o) => o.cwd === cwd)) out.push({ cwd, on: c.machine, timeout: 10_000 });
    return out;
  }

  inRoom(url) {
    const r = this.rs.room; if (!r?.owner || !r?.repo) return true;
    return String(url).toLowerCase().startsWith(`https://github.com/${r.owner}/${r.repo}/`.toLowerCase());
  }

  async prAttachment() {
    for (const o of this.cmdFolders()) {
      const r = await exec("gh", ["pr", "view", "--json", "number,title,url"], o).catch(() => null);
      if (!r || r.code !== 0) continue;
      try {
        const j = JSON.parse(r.stdout);
        if (Number.isInteger(j.number) && typeof j.url === "string" && this.inRoom(j.url))        // a PR from another repo can't go in this room
          return { att: { kind: "pr", number: j.number, url: j.url, title: String(j.title ?? "").slice(0, 300) } };
      } catch { /* try the next folder */ }
    }
    return { error: "no_pr" };
  }

  async fileAttachment(arg) {
    const ref = parseFileArg(arg);
    if (!ref) return { error: "bad_file_ref" };
    for (const o of this.cmdFolders()) {
      const git = (args) => exec("git", args, o).catch(() => ({ code: 1, stdout: "" }));
      const remote = await detectRoom(exec, o.cwd, o.on);
      if (remote.status !== "ok" || roomKey(remote.remote) !== roomKey({ owner: this.rs.room?.owner, repo: this.rs.room?.repo })) continue;
      const [root, rel, sha] = await Promise.all([git(["rev-parse", "--show-toplevel"]), git(["ls-files", "-s", "--full-name", "--", `:(literal)${ref.path}`]), git(["rev-parse", "--short=7", "HEAD"])]);
      const tracked = plainTrackedFile(rel.stdout);                      // symlinks and submodules are refused: they can point outside the repo
      const relPath = tracked?.path;
      if (root.code !== 0 || !relPath) continue;                      // not tracked here: nothing safe to link to
      const abs = `${root.stdout.trim()}/${relPath}`;
      if ((await exec("test", ["-L", abs], o).catch(() => ({ code: 1 }))).code === 0) continue;   // the checkout was swapped for a link after commit
      const text = await readTextFile(abs, { on: o.on }).catch(() => null);
      const snippet = text == null ? null : sliceLines(text, ref.line, ref.end ?? ref.line);
      if (snippet == null) continue;
      const sha7 = /^[0-9a-f]{7}$/.test(sha.stdout.trim()) ? sha.stdout.trim() : undefined;
      return { att: { kind: "file_line", path: relPath, line: ref.line, ...(ref.end ? { end_line: ref.end } : {}), ...(sha7 ? { sha7 } : {}), snippet } };
    }
    return { error: "no_file" };
  }

  setStatus(next, cx) {
    this.status = next; this.statusMenu = false;
    this.store.setItem("chat.status", next);
    const branch = this.cfg.sharePresenceBranch ? this.contextKey().branch : undefined;
    this.conn?.send({ t: "presence.set", status: next, ...(branch ? { branch } : {}) });
    cx.notify();
  }

  react(seq, emoji, on, cx) {
    const m = this.rs.messages.find((x) => x.seq === seq);
    if (!m || !this.rs.me) return;
    applyReaction(m, this.rs.me.user_id, emoji, on);          // optimistic; the server's broadcast is idempotent
    this.conn?.send({ t: "react", seq, emoji, on });
    this.pickerSeq = null; cx.notify();
  }

  startEdit(m, cx) {
    if (!canEdit(m, this.rs.me?.user_id)) { this.fail("edit_window_closed", cx); return; }
    this.editing = { seq: m.seq, restore: this.editing ? this.editing.restore : this.draft.value() };
    this.replyTo = null; this.pickerSeq = null; this.confirmDeleteSeq = null; this.mention = null;
    this.draft.set_value(m.body); this.draft.focus(); cx.notify();
  }

  cancelEdit(cx) {
    if (!this.editing) return;
    this.draft.set_value(this.editing.restore); this.editing = null; cx.notify();
  }

  submitEdit(cx) {
    const m = this.rs.messages.find((x) => x.seq === this.editing.seq);
    const body = this.draft.value().trim();
    if (!m || !canEdit(m, this.rs.me?.user_id)) { this.fail("edit_window_closed", cx); return; }
    if (!body) { this.fail("empty_body", cx); return; }
    if ([...body].length > LIMITS.bodyMax) { this.fail("body_too_long", cx); return; }
    if (body !== m.body) {
      this.conn?.send({ t: "msg.edit", seq: m.seq, body });
      m.body = body; m.edited_at = Date.now();                  // optimistic; the server's broadcast confirms (or an error shows)
    }
    this.draft.set_value(this.editing.restore); this.editing = null; this.rs.error = null; cx.notify();
  }

  deleteMessage(seq, cx) {
    this.conn?.send({ t: "msg.delete", seq });
    this.confirmDeleteSeq = null; cx.notify();
  }

  startReply(m, cx) {
    const first = (m.body || "").split("\n").find((l) => l.trim()) ?? (m.ctx?.some((a) => a.kind === "image") ? "📷 image" : "");
    this.replyTo = { seq: m.seq, login: m.author.login, snippet: [...first.trim()].slice(0, 80).join("") };
    this.pickerSeq = null; this.draft.focus(); cx.notify();
  }

  mentionPeople() {
    const rs = this.rs;
    return [...(rs.roster ?? rs.members), ...rs.online.values()];
  }

  updateMention() {
    const text = this.draft.value();
    const q = mentionQuery(text, this.draft.selected_range().end);
    const items = q ? rankCandidates(this.mentionPeople(), q.query, { meId: this.rs.me?.user_id, online: new Set(this.rs.online.keys()) }) : [];
    const prev = this.mention;
    this.mention = items.length ? { q, items, index: prev && prev.q.start === q.start ? Math.min(prev.index, items.length - 1) : 0 } : null;
  }

  acceptMention(cx, i = this.mention?.index ?? 0) {
    const m = this.mention; if (!m) return;
    const it = m.items[i]; if (!it) return;
    const e = mentionEdit(m.q, m.q.start + 1 + m.q.query.length, it.login);
    this.mention = null;
    this.draft.set_selected_range(e.range);
    this.draft.replace(e.text);
    this.draft.focus(); cx.notify();
  }

  onDraftChange() {
    if (this.review && !this.draft.value().trim()) this.review = null;
    if (this.phase === "room") { const before = this.mention; this.updateMention(); if (before || this.mention) this.requestRender = true; }
    if (this.phase !== "room" || !this.draft.value()) return;
    const now = Date.now();
    if (now - this.lastTyping > 4000) { this.lastTyping = now; this.conn?.send({ t: "typing", on: true }); }
  }

  loadEarlier(cx) {
    if (this.rs.loadingHistory || !this.rs.messages.length) return;
    this.rs.loadingHistory = true;
    this.conn?.send({ t: "history.before", before_seq: this.rs.messages[0].seq, limit: 50 });
    cx.notify();
  }

  // ---- auth ------------------------------------------------------------------------------
  signIn(cx) {
    this.authError = null;
    cx.spawn(async (cx) => {
      try {
        if (this.cfg.devLogin) {
          await this.api.devLogin(this.cfg.devLogin);
          if (this.target) this.openRoom(this.target, cx); else this.detect(cx, true);
          cx.notify(); return;
        }
        const d = await this.api.deviceStart();
        if (!isDeviceUri(d.verification_uri)) { this.authError = "The server sent an unexpected sign-in address, so it was not opened. Check that your server address is right and that you trust it."; this.phase = "auth_error"; cx.notify(); return; }
        this.device = { user_code: d.user_code, uri: d.verification_uri, expires: Date.now() + d.expires_in * 1000 };
        this.phase = "auth_device"; cx.notify();
        let interval = (d.interval ?? 5) * 1000;
        for (;;) {
          await new Promise((res) => cx.timer.after(interval, () => res()));
          if (this.phase !== "auth_device") return;                      // cancelled
          if (Date.now() > this.device.expires) { this.authError = "The code expired."; this.phase = "auth_error"; cx.notify(); return; }
          const r = await this.api.devicePoll(d.device_code);
          if (r.status === "ok") { this.device = null; if (this.target) this.openRoom(this.target, cx); else this.detect(cx, true); cx.notify(); return; }
          if (r.status === "failed") { this.authError = r.error === "access_denied" ? "Sign-in was denied." : "Sign-in failed."; this.phase = "auth_error"; cx.notify(); return; }
          if (r.slow_down) interval += 5000;
        }
      } catch (e) {
        this.authError = e.code === "network" ? "Can't reach the chat server." : e.code === "not_configured" ? "The chat server has no GitHub App configured." : "Sign-in failed.";
        this.phase = "auth_error"; cx.notify();
      }
    });
  }

  // ---- keys ------------------------------------------------------------------------------
  onKey(e, cx) {
    const mod = e.modifiers?.platform || e.modifiers?.control;
    if (this.mention && ["up", "down", "tab", "escape"].includes(e.key)) {
      const n = this.mention.items.length;
      if (e.key === "up") this.mention.index = (this.mention.index + n - 1) % n;
      else if (e.key === "down") this.mention.index = (this.mention.index + 1) % n;
      else if (e.key === "tab") { this.acceptMention(cx); cx.stop_propagation(); return; }
      else this.mention = null;
      cx.notify(); cx.stop_propagation(); return;
    }
    if (e.key === "up" && !this.mention && !this.editing && !this.draft.value() && this.phase === "room") {
      const last = lastEditable(this.rs.messages, this.rs.me?.user_id);
      if (last) { this.startEdit(last, cx); cx.stop_propagation(); return; }
    }
    if (e.key === "escape" && this.review && !this.editing && !this.mention) { this.review = null; this.draft.set_value(""); cx.notify(); cx.stop_propagation(); return; }
    if (e.key === "escape" && (this.editing || this.confirmDeleteSeq !== null || this.pickerSeq !== null || this.replyTo)) {
      if (this.editing) this.cancelEdit(cx);
      else if (this.confirmDeleteSeq !== null) this.confirmDeleteSeq = null;
      else if (this.pickerSeq !== null) this.pickerSeq = null; else this.replyTo = null;
      cx.notify(); cx.stop_propagation(); return;
    }
    if (e.key === "escape") { if (this.modPane) { this.modPane = null; cx.notify(); } else if (this.profile) { this.profile = null; cx.notify(); } else if (!this.docked) closeOverlay(props()?.overlay); cx.stop_propagation(); }
    else if (mod && e.key === "\\") { this.sidebarOpen = !this.sidebarOpen; cx.notify(); }
  }

  // ---- rendering helpers -------------------------------------------------------------------
  avatar(login, size, url) {
    const file = checking() ? null : this.avatars.path(url);
    const box = div().size(size).rounded(size / 2).flex_none().overflow_hidden().bg(hue(login || "?")).items_center().justify_center();
    return file
      ? box.child(image(file).size_full())
      : box.text_size(size * 0.42).font_semibold().text_color("#ffffff").child((login || "?")[0].toUpperCase());
  }

  openProfile(u, cx) {
    if (!this.target) return;
    const target = this.target; const id = u.user_id;
    this.modPane = null;
    this.profile = { user_id: id, login: u.login, avatar: u.avatar, state: "loading" };
    cx.notify();
    cx.spawn(async (cx) => {
      let next;
      try { next = { state: "ok", ...(await this.api.profile(target, id)).profile }; }
      catch (e) { next = { state: e.status === 404 ? "gone" : "error" }; }
      if (this.profile?.user_id !== id) return;       // closed or switched meanwhile
      this.profile = { ...this.profile, ...next, avatar: this.profile.avatar }; cx.notify();
    });
  }

  profilePane(t) {
    const p = this.profile;
    const row = (k, v) => h_flex().gap(8).text_size(12).child(div().w(70).flex_none().text_color(t.muted).child(k)).child(div().flex_1().min_w(0).text_color(t.foreground).child(v));
    const lines = p.state === "ok" ? profileLines(p) : [];
    return v_flex().w(PROFILE_W).flex_none().bg(t.surface).border_l_1().border_color(t.border).id("profile").overflow_y_scrollbar()
      .child(h_flex().h(32).px(12).items_center().child(div().text_size(10).font_semibold().text_color(t.muted).child("PROFILE")).child(div().flex_1())
        .child(div().id("tc-pclose").size(22).rounded(5).items_center().justify_center().text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.profile = null; cx.notify(); }).child(div().pt(2).text_size(12).child("✕"))))
      .child(v_flex().px(14).pb(14).gap(10)
        .child(h_flex().gap(10).items_center().child(this.avatar(p.login, 48, p.avatar))
          .child(v_flex().min_w(0).child(div().font_semibold().text_size(14).truncate().child(p.name || p.login))
            .when(Boolean(p.name), (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(`@${p.login}`)))))
        .when(p.state === "loading", (el) => el.child(div().text_size(12).text_color(t.muted).child("Loading…")))
        .when(p.state === "error", (el) => el.child(div().text_size(12).text_color(t.blocked).child("Couldn't load the profile.")))
        .when(p.state === "gone", (el) => el.child(div().text_size(12).text_color(t.muted).child("This person is no longer in the room.")))
        .when(p.state === "ok" && Boolean(p.bio), (el) => el.child(div().text_size(12).text_color(t.foreground).child(p.bio)))
        .children(lines.map(([k, v]) => row(k, v)))
        .when(p.state === "ok", (el) => el.child(h_flex().gap(8).pt(4)
          .child(this.button(t, "tc-gh", "GitHub", false, (_e, cx) => openGithub(cx, p.html_url)))
          .child(this.button(t, "tc-mention", this.mentionCopied ? "Copied" : "Copy @mention", false, (_e, cx) => { cx.write_to_clipboard(`@${p.login} `); this.mentionCopied = true; cx.notify(); }))))
        .when(this.rs.me?.mod === true && p.user_id !== this.rs.me?.user_id, (el) => el.child(this.modPanel(t, p))));
  }

  /** Moderator controls on a person's profile. The server decides who may act; a mod can't mute or remove another mod. */
  modPanel(t, p) {
    const blk = blockFor(this.rs, p.user_id);
    const act = (frame) => (_e, cx) => { this.conn?.send({ ...frame, user_id: p.user_id }); this.confirmRemove = null; cx.notify(); };
    const small = (id, label, onClick, danger = false) => h_flex().id(id).h(26).px(10).items_center().rounded(6).cursor_pointer().text_size(12).font_semibold()
      .bg(danger ? t.blocked : t.raised).text_color(danger ? "#ffffff" : t.foreground).when(!danger, (e) => e.border_1().border_color(t.border)).hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    return v_flex().gap(6).pt(10).mt(4).border_t_1().border_color(t.border)
      .child(div().text_size(10).font_semibold().text_color(t.muted).child("MODERATION"))
      .when(blk?.kind === "ban", (el) => el.child(div().text_size(12).text_color(t.blocked).child("Removed from this room"))
        .child(h_flex().gap(6).child(small("tc-mrestore", "Let back in", act({ t: "mod.restore" })))))
      .when(blk?.kind === "mute", (el) => el.child(div().text_size(12).text_color(t.working).child(blk.until ? `Muted ${muteLabel(blk.until).replace(/^until /, "until ")}` : "Muted until unmuted"))
        .child(h_flex().gap(6).child(small("tc-munmute", "Unmute", act({ t: "mod.unmute" })))))
      .when(!blk, (el) => el.child(h_flex().gap(6).flex_wrap()
        .child(small("tc-mute1", "Mute 1 hour", act({ t: "mod.mute", minutes: 60 })))
        .child(small("tc-mute24", "Mute 24 hours", act({ t: "mod.mute", minutes: 1440 })))))
      .when(blk?.kind !== "ban", (el) => el.child(this.confirmRemove === p.user_id
        ? h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(`Remove ${p.login}?`)
            .child(small("tc-mremove-yes", "Remove", act({ t: "mod.remove" }), true))
            .child(small("tc-mremove-no", "Cancel", (_e, cx) => { this.confirmRemove = null; cx.notify(); }))
        : h_flex().gap(6).child(small("tc-mremove", "Remove from room…", (_e, cx) => { this.confirmRemove = p.user_id; cx.notify(); }))));
  }

  /** Moderators: open reports (one card per message) and the log of what moderators did. */
  modPaneView(t) {
    const tab = this.modPane, rs = this.rs;
    const groups = groupReports(rs.reports);
    const tabBtn = (id, label, key) => div().id(id).px(8).h(22).rounded(5).items_center().cursor_pointer().text_size(11).font_semibold()
      .bg(tab === key ? t.raised : "transparent").text_color(tab === key ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.modPane = key; if (key === "log") this.conn?.send({ t: "mod.log" }); cx.notify(); }).child(label);
    const small = (id, label, onClick, danger = false) => h_flex().id(id).h(24).px(8).items_center().rounded(5).cursor_pointer().text_size(11).font_semibold()
      .bg(danger ? t.blocked : t.raised).text_color(danger ? "#ffffff" : t.foreground).when(!danger, (e) => e.border_1().border_color(t.border)).hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    const hhmm = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return v_flex().w(PROFILE_W + 60).flex_none().bg(t.surface).border_l_1().border_color(t.border).id("modpane").overflow_y_scrollbar()
      .child(h_flex().h(32).px(12).gap(4).items_center().child(div().text_size(10).font_semibold().text_color(t.muted).mr(6).child("MODERATION"))
        .child(tabBtn("tc-mtab-r", `Reports${groups.length ? ` (${groups.length})` : ""}`, "reports")).child(tabBtn("tc-mtab-l", "Log", "log")).child(div().flex_1())
        .child(div().id("tc-mpclose").size(22).rounded(5).items_center().justify_center().text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.modPane = null; cx.notify(); }).child(div().pt(2).text_size(12).child("✕"))))
      .when(tab === "reports", (el) => el.child(v_flex().px(12).pb(12).gap(10)
        .when(groups.length === 0, (e) => e.child(div().text_size(12).text_color(t.muted).child("No open reports.")))
        .children(groups.map((g) => v_flex().id(`rg-${g.seq}`).gap(4).p(8).rounded(6).border_1().border_color(t.border).bg(t.background)
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child(`${g.target} · ${g.reasons.map((r) => REPORT_LABEL[r] ?? r).join(", ")}`))
          .child(div().text_size(12).text_color(t.muted).child(g.excerpt ? `“${g.excerpt}”` : "(no text)"))
          .child(div().text_size(10).text_color(t.dim).child(`Reported by ${[...new Set(g.reporters)].join(", ")} · ${hhmm(g.ts)}`))
          .child(h_flex().gap(6).pt(2)
            .child(small(`rgd-${g.seq}`, "Delete message", (_e, cx) => { this.conn?.send({ t: "msg.delete", seq: g.seq }); cx.notify(); }, true))
            .child(small(`rgm-${g.seq}`, "Mute 1 hour", (_e, cx) => { this.conn?.send({ t: "mod.mute", user_id: g.target_id, minutes: 60 }); cx.notify(); }))
            .child(small(`rgx-${g.seq}`, "Dismiss", (_e, cx) => { for (const id of g.ids) this.conn?.send({ t: "mod.resolve", id }); cx.notify(); })))))))
      .when(tab === "log", (el) => el.child(v_flex().px(12).pb(12).gap(6)
        .when(rs.modLog === null, (e) => e.child(div().text_size(12).text_color(t.muted).child("Loading…")))
        .when(Array.isArray(rs.modLog) && rs.modLog.length === 0, (e) => e.child(div().text_size(12).text_color(t.muted).child("Nothing yet.")))
        .children((rs.modLog ?? []).map((e, i) => h_flex().id(`ml-${i}`).gap(8).text_size(12)
          .child(div().w(52).flex_none().text_color(t.dim).child(hhmm(e.ts))).child(div().flex_1().min_w(0).text_color(t.foreground).child(modLogText(e)))))))
  }

  button(t, id, label, primary, onClick) {
    return h_flex().id(id).h(30).px(14).items_center().rounded(6).cursor_pointer().text_size(13).font_semibold()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .when(!primary, (el) => el.border_1().border_color(t.border))
      .hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
  }

  centered(t, title, text, buttons = [], extra = null) {
    return v_flex().flex_1().items_center().justify_center().gap(12).px(60)
      .child(div().text_size(16).font_semibold().text_color(t.foreground).child(title))
      .child(div().max_w(380).text_size(13).text_color(t.muted).child(text))
      .when(Boolean(extra), (el) => el.child(extra))
      .when(buttons.length > 0, (el) => el.child(h_flex().gap(8).children(buttons)));
  }

  switchTo(r, cx) {
    this.switcherOpen = false; this.note = null;
    this.openRoom({ kind: "repo", owner: r.owner, repo: r.repo }, cx);
    this.setPinned(true);
    cx.notify();
  }

  header(t) {
    const rs = this.rs; const inRoom = this.phase === "room";
    const dot = !inRoom ? t.dim : rs.status === "live" ? t.done : rs.status === "offline" ? t.dim : t.working;
    const name = this.target ? `${this.target.owner}/${this.target.repo ?? ""}` : "Emanci Chat";
    const online = inRoom ? rs.online.size : 0;
    const hasOthers = this.recent().length > 1;
    return h_flex().h(HEADER_H).flex_none().px(12).gap(4).items_center().bg(t.chrome).border_b_1().border_color(t.border)
      .child(div().size(8).rounded(4).flex_none().bg(dot))
      .child(h_flex().id("tc-rooms").gap(4).items_center().rounded(5).px(4).py(2).min_w(0)
        .when(hasOthers, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => { this.switcherOpen = !this.switcherOpen; cx.notify(); }))
        .child(div().font_semibold().text_size(13).truncate().child(name))
        .when(hasOthers, (el) => el.child(div().text_size(10).text_color(t.muted).child(this.switcherOpen ? "▴" : "▾"))))
      .child(div().flex_1())
      .when(inRoom && rs.status === "live", (el) => el.child(h_flex().h(24).px(8).items_center().text_size(12).text_color(t.muted).child(`${online} online`)))
      .when(inRoom, (el) => el.child(h_flex().id("tc-status").gap(6).px(8).h(24).rounded(5).items_center().text_size(12).text_color(t.muted).cursor_pointer()
        .hover((st) => st.bg(t.hover)).on_click((_e, cx) => { this.statusMenu = !this.statusMenu; this.switcherOpen = false; cx.notify(); })
        .child(div().size(7).rounded(4).bg(statusColor(t, this.status))).child(STATUS_LABEL[this.status])))
      .when(Boolean(this.target), (el) => el.child(h_flex().id("tc-pin").px(8).h(24).rounded(5).items_center().justify_center().text_size(12)
        .text_color(this.pinned ? t.accent : t.muted).cursor_pointer().hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => { this.setPinned(!this.pinned); if (!this.pinned) { this.note = null; this.detect(cx, true); } cx.notify(); })
        .child(this.pinned ? "Pinned" : "Following")))
      .child(h_flex().id("tc-dock").px(8).h(24).rounded(5).items_center().text_size(12).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { if (this.docked) this.undock(); else this.dock(cx); })
        .child(this.docking ? "Docking…" : this.docked ? "Undock" : "Dock"))
      .when(!this.docked, (el) => el.child(div().id("tc-close").size(24).rounded(5).items_center().justify_center().text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click(() => closeOverlay(props()?.overlay)).child(div().pt(2).text_size(12).child("✕"))));
  }

  statusPicker(t) {
    const opts = [["active", "Online", "Visible to your team"], ["away", "Away", "Shown as away"], ["busy", "Busy", "Notifications are muted"], ["invisible", "Offline", "Others won't see you online"]];
    return v_flex().flex_none().bg(t.popover).border_b_1().border_color(t.border).py(4).id("tc-statusmenu")
      .children(opts.map(([k, name, hint]) => h_flex().id(`st-${k}`).h(30).px(12).gap(8).items_center().text_size(12).cursor_pointer()
        .bg(k === this.status ? t.selected : t.popover).hover((st) => st.bg(t.hover)).on_click((_e, cx) => this.setStatus(k, cx))
        .child(div().size(8).rounded(4).bg(statusColor(t, k))).child(div().text_color(t.foreground).child(name))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child(hint))));
  }

  switcher(t) {
    const cur = this.target ? `${this.target.owner}/${this.target.repo}`.toLowerCase() : "";
    return v_flex().flex_none().bg(t.popover).border_b_1().border_color(t.border).py(4).id("tc-switcher")
      .child(div().px(12).pt(4).pb(2).text_size(10).text_color(t.muted).font_semibold().child("RECENT ROOMS"))
      .children(this.recent().map((r, i) => h_flex().id(`tc-room-${i}`).h(28).px(12).gap(8).items_center().text_size(12)
        .text_color(`${r.owner}/${r.repo}`.toLowerCase() === cur ? t.accent : t.foreground).cursor_pointer().hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => this.switchTo(r, cx)).child(div().truncate().child(`${r.owner}/${r.repo}`))));
  }

  noteStrip(t) {
    return h_flex().h(22).flex_none().px(12).items_center().bg(t.surface).border_b_1().border_color(t.border).text_size(11).text_color(t.muted)
      .child(div().truncate().child(`Showing ${this.target.owner}/${this.target.repo} · ${this.note}`));
  }

  card(t, a, cx) {
    const chip = (id, icon, label, sub, url) => h_flex().id(id).gap(8).items_center().mt(4).px(10).py(5).rounded(6)
      .bg(t.surface).border_1().border_color(t.border).text_size(12).max_w(420)
      .when(Boolean(url), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => openGithub(cx, url)))
      .child(div().text_color(t.accent).child(icon)).child(div().truncate().child(label))
      .when(Boolean(sub), (el) => el.child(div().text_color(t.dim).child(sub)));
    const o = this.rs.room?.owner, r = this.rs.room?.repo;
    if (a.kind === "branch") return chip(`c-b-${a.name}`, "⎇", a.name, a.sha7);
    if (a.kind === "file_line") return v_flex().gap(0).child(chip(`c-f-${a.path}-${a.line}`, "⌗", `${a.path}:${a.line}${a.end_line ? "-" + a.end_line : ""}`, a.sha7,
      o && r && a.sha7 ? `https://github.com/${o}/${r}/blob/${a.sha7}/${a.path}#L${a.line}` : null))
      .when(Boolean(a.snippet), (el) => el.child(div().id(`sn-${a.path}-${a.line}`).mt(2).px(10).py(6).rounded(6).bg(t.surface).border_1().border_color(t.border)
        .max_w(520).text_size(11).text_color(t.foreground).font_family(String(settings().font_family || "Menlo")).overflow_hidden().max_h(140).child(a.snippet)));
    if (a.kind === "image") return this.imageCard(t, a);
    if (a.kind === "pr") return chip(`c-p-${a.number}`, "⑂", `#${a.number}${a.title ? " " + a.title : ""}`, null, safeUrl(a.url) ? a.url : null);
    return null;
  }

  bodyView(t, m, md) {
    const key = m.seq ?? m.client_id;
    const segs = splitFences(m.body);
    if (segs.length === 1 && segs[0].type === "text") return TextView.markdown(`tv-${key}-${m.edited_at ?? 0}`, md).raw_html(false).selectable(true);
    const owner = this.rs.room?.owner;
    return v_flex().gap(4).children(segs.map((sg, i) => sg.type === "code"
      ? this.codeBlock(t, sg, `${key}-${i}`)
      : sg.text.trim() ? TextView.markdown(`tv-${key}-${i}-${m.edited_at ?? 0}`, linkRefs(prepareMarkdown(sg.text.trim()), owner)).raw_html(false).selectable(true) : null).filter(Boolean));
  }

  codeBlock(t, sg, key) {
    const lines = sg.text.split("\n"); const long = lines.length > 14; const open = this.expandedCode.has(key);
    const mono = String(settings().font_family || "Menlo");
    const btn = (id, label, on) => div().id(id).px(6).h(18).rounded(4).items_center().cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.raised).text_color(t.foreground)).on_click(on).child(label);
    return v_flex().id(`cb-${key}`).rounded(6).border_1().border_color(t.border).bg(t.surface).max_w(640).overflow_hidden()
      .child(h_flex().h(22).px(8).gap(6).items_center().bg(t.chrome).border_b_1().border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().child(`${sg.lang || "text"} · ${lines.length} line${lines.length === 1 ? "" : "s"}`)).child(div().flex_1())
        .when(long, (el) => el.child(btn(`cbx-${key}`, open ? "Collapse" : "Expand", (_e, cx) => { if (open) this.expandedCode.delete(key); else this.expandedCode.add(key); cx.notify(); })))
        .child(btn(`cbc-${key}`, this.copiedKey === key ? "Copied" : "Copy", (_e, cx) => {
          cx.write_to_clipboard(sg.text); this.copiedKey = key; cx.notify();
          cx.timer.after(1500, (cx2) => { if (this.copiedKey === key) { this.copiedKey = null; cx2.notify(); } });
        })))
      .child(v_flex().id(`cbs-${key}`).px(8).py(6).text_size(12).text_color(t.foreground).font_family(mono).max_h(open ? 520 : 220).overflow_y_scrollbar()
        .children(lines.map((l) => div().child(l ? l.replace(/^ +/, (sp) => "\u00A0".repeat(sp.length)) : "\u00A0"))));
  }

  imageCard(t, a) {
    const rel = checking() ? null : this.images.path(a, this.target);
    const d = fit(a.w, a.h);
    const box = div().id(`img-${a.id}`).mt(4).w(d.w).h(d.h).rounded(6).overflow_hidden().border_1().border_color(t.border).bg(t.surface);
    return rel
      ? box.cursor_pointer().on_click(() => { exec("open", [`${appHome()}/${rel}`]).catch(() => {}); }).child(image(rel).size_full())
      : box.items_center().justify_center().text_size(11).text_color(t.dim).child(`image${a.bytes ? ` · ${humanSize(a.bytes)}` : ""}`);
  }

  refCards(t, m) {
    const room = this.rs.room; if (!room?.owner || !room?.repo || checking()) return [];
    const have = new Set((m.ctx ?? []).filter((a) => a.kind === "pr").map((a) => a.number));
    return extractRefs(m.body, room).filter((n) => !have.has(n)).map((n) => {
      const d = this.refs.get(room.owner, room.repo, n);
      const url = `https://github.com/${room.owner}/${room.repo}/issues/${n}`;       // GitHub redirects to /pull/N for PRs
      const card = h_flex().id(`ref-${m.seq ?? m.client_id}-${n}`).gap(8).items_center().mt(4).px(10).py(5).rounded(6).bg(t.surface).border_1().border_color(t.border)
        .text_size(12).max_w(520).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => openGithub(cx, d && typeof d === "object" ? d.url : url));
      if (!d || typeof d !== "object") return card.child(div().text_color(t.accent).child("#")).child(div().text_color(t.muted).child(d === "loading" ? `#${n} …` : `#${n}`));
      const color = d.state === "merged" ? t.accent : d.state === "closed" ? t.blocked : d.state === "draft" ? t.dim : t.done;
      const ci = d.ci === "pass" ? ["✓ checks", t.done] : d.ci === "fail" ? ["✗ checks", t.blocked] : d.ci === "pending" ? ["● checks", t.working] : null;
      return card.child(div().text_color(color).child(d.type === "pr" ? "⑂" : "◉"))
        .child(div().truncate().text_color(t.foreground).child(`#${d.number} ${d.title}`))
        .child(div().text_color(color).child(d.state))
        .when(Boolean(ci), (el) => el.child(div().text_color(ci[1]).child(ci[0])))
        .when(d.review === "approved", (el) => el.child(div().text_color(t.done).child("approved")))
        .when(d.review === "changes_requested", (el) => el.child(div().text_color(t.blocked).child("changes requested")));
    });
  }

  systemRow(t, m, cx) {
    const mine = this.rs.me && m.mentions?.includes(this.rs.me.user_id);
    const bad = m.body.startsWith("✗"), good = m.body.startsWith("✓");
    return h_flex().id(`m-${m.seq}`).gap(8).px(6).py(3).rounded(6).items_start()
      .when(mine, (el) => el.bg(t.selected))
      .child(div().w(AVATAR).flex_none().items_center().justify_center().text_size(13).text_color(bad ? t.blocked : good ? t.done : t.accent).child(bad || good ? "" : "◆"))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_baseline().text_size(12)
          .child(div().text_color(bad ? t.blocked : good ? t.done : t.muted).child(m.body))
          .child(div().text_size(11).text_color(t.dim).child(timeOf(m.ts)))
          .when(Boolean(m.demo), (el) => el.child(div().text_size(10).text_color(t.dim).child("demo · local only"))))
        .children((m.ctx ?? []).map((a) => this.card(t, a, cx)).filter(Boolean)));
  }

  messageRow(t, m, prev, cx, pendingState = null) {
    if (m.system) return this.systemRow(t, m, cx);
    const grouped = prev && prev.author.user_id === m.author.user_id && m.ts - prev.ts < 5 * 60_000 && !pendingState;
    const mine = this.rs.me && m.mentions?.includes(this.rs.me.user_id);
    const md = linkRefs(prepareMarkdown(m.body), this.rs.room?.owner);
    const body = m.deleted
      ? div().text_size(13).text_color(t.dim).child(m.deleted_by ? `message removed by moderator ${m.deleted_by}` : "message deleted")
      : div().text_size(13).text_color(pendingState === "sending" ? t.muted : t.foreground)
          .when(mine, (el) => el.bg(t.selected).rounded(4).px(4))
          .child(this.bodyView(t, m, md));
    const live = m.seq != null && !m.deleted && !pendingState;
    const hovered = live && (this.hoverSeq === m.seq || this.pickerSeq === m.seq || this.confirmDeleteSeq === m.seq || this.reportSeq === m.seq);
    const me = this.rs.me?.user_id;
    const chips = live ? reactionChips(m, this.rs.me?.user_id, REACTIONS) : [];
    return h_flex().id(`m-${m.seq ?? m.client_id}`).gap(8).px(6).py(grouped ? 1 : 4).rounded(6)
      .hover((s) => s.bg(t.hover))
      .when(live, (el) => el.on_hover((h, cx) => {
        if (h && this.hoverSeq !== m.seq) { this.hoverSeq = m.seq; cx.notify(); }
        else if (!h && this.hoverSeq === m.seq) { this.hoverSeq = null; cx.notify(); }
      }))
      .child(grouped ? div().w(AVATAR).flex_none() : this.avatar(m.author.login, AVATAR, m.author.avatar))
      .child(v_flex().flex_1().min_w(0)
        .when(!grouped, (el) => el.child(h_flex().gap(6).items_baseline()
          .child(div().id(`au-${m.seq ?? m.client_id}`).font_semibold().text_size(13).text_color(t.foreground).cursor_pointer().hover((s) => s.text_color(t.accent))
            .on_click((_e, cx) => { this.mentionCopied = false; this.openProfile(m.author, cx); }).child(m.author.login))
          .child(div().text_size(11).text_color(t.dim).child(timeOf(m.ts)))
          .when(Boolean(m.edited_at), (e2) => e2.child(div().text_size(11).text_color(t.dim).child("(edited)")))))
        .when(Boolean(m.reply) && !m.deleted, (el) => el.child(h_flex().gap(6).items_center().mb(2).pl(8).border_l_1().border_color(t.accent).text_size(11).text_color(t.muted)
          .child(div().flex_none().child(`↳ ${m.reply.author}`)).child(div().truncate().text_color(t.dim).child(m.reply.snippet || "…"))))
        .when(Boolean(m.body) || Boolean(m.deleted), (el) => el.child(body))
        .children((m.deleted ? [] : m.ctx ?? []).map((a) => this.card(t, a, cx)).filter(Boolean))
        .children(m.deleted ? [] : this.refCards(t, m))
        .when(chips.length > 0 || this.pickerSeq === m.seq, (el) => el.child(h_flex().gap(4).mt(4).items_center()
          .children(chips.map((c) => h_flex().id(`rx-${m.seq}-${c.emoji}`).gap(4).px(7).h(22).rounded(11).items_center().text_size(12).cursor_pointer()
            .border_1().border_color(c.mine ? t.accent : t.border).bg(c.mine ? t.selected : t.surface).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.react(m.seq, c.emoji, !c.mine, cx)).child(c.emoji).child(div().text_color(t.muted).child(String(c.count)))))
          .when(this.pickerSeq === m.seq, (e2) => e2.children(REACTIONS.map((emo) => div().id(`pk-${m.seq}-${emo}`).size(24).rounded(5).items_center().justify_center().text_size(14).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.react(m.seq, emo, true, cx)).child(emo))))))
        .when(pendingState === "sending", (el) => el.child(div().text_size(11).text_color(t.dim).child("sending…")))
        .when(pendingState === "failed", (el) => el.child(h_flex().gap(8).text_size(12)
          .child(div().text_color(t.blocked).child(this.failText(m)))
          .child(div().id(`r-${m.client_id}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => this.retry(m.client_id, cx)).child("Retry"))
          .child(div().id(`d-${m.client_id}`).text_color(t.muted).cursor_pointer().on_click((_e, cx) => this.discard(m.client_id, cx)).child("Delete")))))
      .when(hovered, (el) => el.child(this.confirmDeleteSeq === m.seq
        ? h_flex().gap(6).flex_none().items_center().text_size(11).text_color(t.muted)
            .child(m.author.user_id === me ? "Delete this message?" : `Remove ${m.author.login}'s message as a moderator?`)
            .child(div().id(`dy-${m.seq}`).px(8).h(20).rounded(5).items_center().cursor_pointer().bg(t.blocked).text_color("#ffffff").on_click((_e, cx) => this.deleteMessage(m.seq, cx)).child("Delete"))
            .child(div().id(`dn-${m.seq}`).px(8).h(20).rounded(5).items_center().cursor_pointer().hover((s) => s.bg(t.raised)).on_click((_e, cx) => { this.confirmDeleteSeq = null; cx.notify(); }).child("Cancel"))
        : this.reportSeq === m.seq
        ? h_flex().gap(4).flex_none().items_center().flex_wrap().text_size(11).text_color(t.muted)
            .child("Report as")
            .children(REPORT_REASONS.map((r) => div().id(`rp-${m.seq}-${r}`).px(8).h(20).rounded(5).items_center().cursor_pointer().bg(t.raised).hover((s) => s.opacity(0.85)).text_color(t.foreground)
              .on_click((_e, cx) => { this.conn?.send({ t: "msg.report", seq: m.seq, reason: r }); this.reportSeq = null; cx.notify(); }).child(REPORT_LABEL[r])))
            .child(div().id(`rpn-${m.seq}`).px(8).h(20).rounded(5).items_center().cursor_pointer().hover((s) => s.bg(t.raised)).on_click((_e, cx) => { this.reportSeq = null; cx.notify(); }).child("Cancel"))
        : h_flex().gap(2).flex_none().items_start().text_size(11).text_color(t.muted)
        .child(div().id(`ra-${m.seq}`).px(6).h(20).rounded(5).items_center().cursor_pointer().hover((s) => s.bg(t.raised).text_color(t.foreground))
          .on_click((_e, cx) => this.startReply(m, cx)).child("Reply"))
        .child(div().id(`rr-${m.seq}`).px(6).h(20).rounded(5).items_center().cursor_pointer().hover((s) => s.bg(t.raised).text_color(t.foreground))
          .on_click((_e, cx) => { this.pickerSeq = this.pickerSeq === m.seq ? null : m.seq; cx.notify(); }).child("React"))
        .when(canEdit(m, me), (e2) => e2.child(div().id(`re-${m.seq}`).px(6).h(20).rounded(5).items_center().cursor_pointer().hover((s) => s.bg(t.raised).text_color(t.foreground))
          .on_click((_e, cx) => this.startEdit(m, cx)).child("Edit")))
        .when(canDelete(m, me, this.rs.me?.mod === true), (e2) => e2.child(div().id(`rd-${m.seq}`).px(6).h(20).rounded(5).items_center().cursor_pointer().hover((s) => s.bg(t.raised).text_color(t.blocked))
          .on_click((_e, cx) => { this.confirmDeleteSeq = m.seq; this.pickerSeq = null; cx.notify(); }).child("Delete")))
        .when(m.author.user_id !== me && !m.system && Boolean(me), (e2) => e2.child(div().id(`rrp-${m.seq}`).px(6).h(20).rounded(5).items_center().cursor_pointer().hover((s) => s.bg(t.raised).text_color(t.blocked))
          .on_click((_e, cx) => { this.reportSeq = m.seq; this.pickerSeq = null; cx.notify(); }).child("Report")))))
  }

  failText(p) {
    if (p.code === "rate_limited") return `Slow down — retry in ${Math.ceil((p.retry_after_ms ?? 1000) / 1000)}s`;
    if (p.code === "body_too_long") return "Too long";
    return "Failed to send";
  }

  timeline(t, cx) {
    const rs = this.rs; const rows = [];
    const shown = rs.messages.slice(-MAX_RENDERED);
    if (rs.hasMore || shown.length < rs.messages.length) {
      rows.push(h_flex().id("earlier").h(28).justify_center().items_center().text_size(12).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => this.loadEarlier(cx)).child(rs.loadingHistory ? "Loading…" : "Load earlier messages"));
    }
    let prev = null, lastDay = null, dividerDone = false;
    for (const m of shown) {
      if (!showMessage(m, this.ghMode, rs.me?.user_id)) continue;
      const d = dayOf(m.ts);
      if (d !== lastDay) {
        lastDay = d; prev = null;
        rows.push(h_flex().h(24).gap(10).items_center().text_size(11).text_color(t.muted)
          .child(div().flex_1().h(1).bg(t.border)).child(dayLabel(m.ts)).child(div().flex_1().h(1).bg(t.border)));
      }
      if (!dividerDone && this.unreadFrom !== null && m.seq > this.unreadFrom && m.author.user_id !== rs.me?.user_id) {
        dividerDone = true;
        rows.push(h_flex().id("unread").h(24).gap(10).items_center().text_size(11).text_color(t.accent)
          .child(div().flex_1().h(1).bg(t.accent)).child("New messages").child(div().flex_1().h(1).bg(t.accent)));
      }
      rows.push(this.messageRow(t, m, prev, cx));
      prev = m;
    }
    for (const m of this.demoMsgs) rows.push(this.systemRow(t, m, cx));
    for (const p of rs.pending) rows.push(this.messageRow(t, { ...p, author: { user_id: rs.me?.user_id, login: rs.me?.login ?? "you" }, ts: p.ts, mentions: [] }, null, cx, p.state));
    if (!rs.messages.length && !rs.pending.length && rs.status === "live") {
      rows.push(v_flex().items_center().gap(6).py(40).text_color(t.muted).text_size(13)
        .child(div().text_color(t.foreground).font_semibold().child("No messages yet. Say hi 👋"))
        .child(div().text_size(12).child("@ mention a teammate · /branch share your branch")));
    }
    if (this.stick) { this.stick = false; try { this.scroll.scroll_to_item(Math.max(0, rows.length - 1)); } catch { /* before first layout */ } }
    return v_flex().id("timeline").flex_1().min_w(0).min_h(0).px(12).py(8).gap(1).overflow_y_scrollbar().track_scroll(this.scroll).children(rows);
  }

  sidebar(t) {
    const { online, offline } = peopleLists(this.rs);
    const label = (s) => div().px(12).pt(8).pb(2).text_size(10).text_color(t.muted).font_semibold().child(s);
    const person = (p, on, showSeen = false) => h_flex().id(`pp-${p.user_id}`).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.mentionCopied = false; this.openProfile(p, cx); }).h(28).px(12).gap(8).items_center().text_size(12).text_color(on ? t.foreground : t.muted)
      .child(this.avatar(p.login, 18, p.avatar)).child(div().truncate().child(p.user_id === this.rs.me?.user_id ? `${p.login} (you)` : p.login))
      .when(on && (p.status === "busy" || p.status === "away"), (el) => el.child(div().size(6).rounded(3).flex_none().bg(statusColor(t, p.status))))
      .when(on && (p.status === "busy" || p.status === "away") && !p.branch, (el) => el.child(div().flex_1()).child(div().text_size(10).text_color(t.dim).child(p.status)))
      .when(Boolean(p.branch) && !showSeen, (el) => el.child(div().flex_1()).child(div().text_size(11).text_color(t.dim).truncate().child(p.branch)))
      .when(showSeen, (el) => el.child(div().flex_1()).child(div().text_size(10).text_color(t.dim).truncate().child(seenLabel(p.last_seen, this.nowTs ?? Date.now()))));
    return v_flex().w(SIDEBAR_W).flex_none().bg(t.surface).border_l_1().border_color(t.border).py(6).overflow_y_scrollbar().id("people")
      .child(label(`ONLINE — ${online.length}`)).children(online.map((p) => person(p, true)))
      .when(offline.length > 0, (el) => el.child(label(`OFFLINE — ${offline.length}`)).children(offline.slice(0, 80).map((p) => person(p, false, true))))
      .child(div().flex_1())
      .when(this.rs.me?.mod === true, (el) => el.child(h_flex().id("tc-modopen").h(28).px(12).gap(6).items_center().text_size(11).text_color(this.rs.reports.length ? t.working : t.muted).cursor_pointer().hover((st) => st.text_color(t.foreground))
        .on_click((_e, cx) => { this.profile = null; this.modPane = "reports"; cx.notify(); })
        .child(this.rs.reports.length ? `Moderation · ${groupReports(this.rs.reports).length} reported` : "Moderation")))
      .when(Boolean(inviteTeammate(this.target?.owner, this.target?.repo)), (el) => el.child(h_flex().id("tc-invite").h(28).px(12).gap(6).items_center().text_size(11).text_color(t.muted).cursor_pointer().hover((st) => st.text_color(t.foreground))
        .on_click((_e, cx) => { cx.write_to_clipboard(inviteTeammate(this.target.owner, this.target.repo)); this.inviteCopied = true; cx.notify(); })
        .child(this.inviteCopied ? "Invite copied. Paste it anywhere." : "Invite a teammate (copy message)")))
      .child(h_flex().id("tc-gh").h(28).px(12).gap(6).items_center().text_size(11).text_color(t.muted).cursor_pointer().hover((st) => st.text_color(t.foreground))
        .on_click((_e, cx) => { this.ghMode = GH_MODES[(GH_MODES.indexOf(this.ghMode) + 1) % GH_MODES.length]; this.store.setItem("chat.gh", this.ghMode); cx.notify(); })
        .child("GitHub activity:").child(div().text_color(t.accent).child(GH_LABEL[this.ghMode])));
  }

  stagedStrip(t) {
    return h_flex().gap(8).py(2).children(this.staged.map((g) => {
      const d = fit(g.w, g.h, 72, 56);
      return v_flex().id(`sg-${g.name}`).gap(2)
        .child(div().w(d.w).h(d.h).rounded(5).overflow_hidden().border_1().border_color(t.border).child(image(g.rel).size_full()))
        .child(h_flex().gap(6).text_size(10).text_color(t.dim).child(humanSize(g.size))
          .child(div().id(`sx-${g.name}`).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.blocked)).on_click((_e, cx) => this.unstage(g.name, cx)).child("✕")));
    }));
  }

  mentionList(t) {
    const m = this.mention;
    return v_flex().id("tc-mentions").rounded(8).border_1().border_color(t.border).bg(t.popover).py(4)
      .children(m.items.map((p, i) => h_flex().id(`mn-${p.user_id}`).h(28).px(10).gap(8).items_center().text_size(12).cursor_pointer()
        .bg(i === m.index ? t.selected : t.popover).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.acceptMention(cx, i))
        .child(this.avatar(p.login, 18, p.avatar))
        .child(div().text_color(t.foreground).truncate().child(p.login))
        .child(div().flex_1())
        .child(div().text_size(10).text_color(p.online ? t.done : t.dim).child(p.online ? "online" : p.on_herdr === false ? "not on Herdr — won't be notified" : seenLabel(p.last_seen)))));
  }

  composer(t) {
    const rs = this.rs;
    const status = rs.error ? this.errorText(rs.error) : typingLabel(typingNames(rs));
    return v_flex().flex_none().bg(t.chrome).border_t_1().border_color(t.border).px(12).pt(4).pb(10).gap(4)
      .when(Boolean(this.mention), (el) => el.child(this.mentionList(t)))
      .when(Boolean(this.review) && !this.editing, (el) => el.child(h_flex().gap(6).items_center().px(8).py(3).rounded(5).bg(t.surface).text_size(11)
        .text_color(this.review.warnings.length ? t.working : t.muted)
        .child(div().flex_1().min_w(0).child(this.review.warnings.length
          ? `⚠ Looks like it contains ${this.review.warnings.join(", ")} — edit it out or press Esc to clear, then Enter to send`
          : `${this.review.note} — review, then press Enter to send`))
        .child(div().id("tc-noreview").cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.review = null; this.draft.set_value(""); cx.notify(); }).child("✕"))))
      .when(Boolean(this.editing), (el) => el.child(h_flex().h(22).gap(6).items_center().px(8).rounded(5).bg(t.surface).text_size(11).text_color(t.muted)
        .child(div().flex_none().text_color(t.accent).child("Editing message")).child(div().flex_1().text_color(t.dim).child("Enter to save · Esc to cancel"))
        .child(div().id("tc-noedit").cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.cancelEdit(cx)).child("✕"))))
      .when(Boolean(this.replyTo) && !this.editing, (el) => el.child(h_flex().h(22).gap(6).items_center().px(8).rounded(5).bg(t.surface).text_size(11).text_color(t.muted)
        .child(div().flex_none().child(`Replying to ${this.replyTo.login}`)).child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.replyTo.snippet))
        .child(div().id("tc-noreply").cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.replyTo = null; cx.notify(); }).child("✕"))))
      .when(this.staged.length > 0, (el) => el.child(this.stagedStrip(t)))
      .child(h_flex().h(16).items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(rs.error ? t.blocked : t.muted).child(this.sending ? "Sending…" : status))
        .child(div().id("tc-attach").text_size(11).text_color(t.accent).cursor_pointer().on_click((_e, cx) => this.pickImages(cx)).child("Attach image")))
      .child(div().rounded(8).border_1().border_color(this.inputFocused ? t.accent : t.input).bg(t.background).px(10).py(8)
        .child(Textarea.new(this.draft).text_size(13).text_color(t.foreground)));
  }

  errorText(e) {
    switch (e.code) {
      case "reported": return "Reported. A moderator will take a look";
      case "duplicate": return "You already reported that message";
      case "muted": return `You're muted ${muteLabel(e.until ?? this.rs.me?.muted_until ?? 0)}`;
      case "target_is_moderator": return "Moderators can't be muted or removed";
      case "not_moderator": return "Only maintainers and admins can do that";
      case "rate_limited": return `Slow down — retry in ${Math.ceil((e.retry_after_ms ?? 1000) / 1000)}s`;
      case "body_too_long": return `Messages are limited to ${LIMITS.bodyMax} characters`;
      case "no_branch": return "No git branch detected for this space";
      case "no_room": return "Open a room first";
      case "no_terminal": return "Couldn't read the focused terminal — click into a terminal first";
      case "no_clip_text": return "Nothing to share: copy some text first (Cmd+C in the terminal)";
      case "edit_window_closed": return "Messages can only be edited for 24 hours";
      case "empty_body": return "A message can't be empty — use Delete to remove it";
      case "no_image": return "No image on the clipboard";
      case "not_an_image": return "That file isn't an image Herdr can read";
      case "too_large": return "That image is too large even after shrinking";
      case "too_many": return `Up to ${LIMITS.ctxMax} attachments per message`;
      case "upload_failed": return "Couldn't upload the image — try again";
      case "no_pr": return "No open PR for this branch (needs the gh CLI signed in)";
      case "no_file": return "File not found in this repo (it must be tracked by git)";
      case "bad_file_ref": return "Use /file path:line or /file path:start-end";
      case "not_author": return "You can only change your own messages";
      default: return "Something went wrong";
    }
  }

  banner(t) {
    const s = this.rs.status;
    if (s === "live" && isMuted(this.rs)) {
      return h_flex().h(24).flex_none().justify_center().items_center().bg(t.raised).text_size(12).font_medium().text_color(t.foreground)
        .child(`You're muted ${muteLabel(this.rs.me.muted_until)}. You can read, but not post.`);
    }
    if (s === "live" || s === "connecting") return null;
    return h_flex().h(24).flex_none().justify_center().items_center().bg(s === "offline" ? t.raised : t.working).text_size(12).font_medium()
      .text_color(s === "offline" ? t.foreground : "#1a1300").child(s === "offline" ? "Offline — messages will send when you reconnect" : "Reconnecting…");
  }

  skeleton(t) {
    const row = (w1, w2) => h_flex().gap(8).py(6)
      .child(div().size(AVATAR).rounded(AVATAR / 2).bg(t.hover).flex_none().loop("opacity", { from: 0.4, to: 1, period: 1200 }))
      .child(v_flex().flex_1().gap(6).pt(4)
        .child(div().h(10).w(w1).rounded(4).bg(t.hover).loop("opacity", { from: 0.4, to: 1, period: 1200 }))
        .child(div().h(10).w(w2).rounded(4).bg(t.hover).loop("opacity", { from: 0.4, to: 1, period: 1200 })));
    return v_flex().flex_1().p(14).children([row(90, 320), row(60, 220), row(110, 380), row(70, 180)]);
  }

  // ---- state screens -----------------------------------------------------------------------
  stateScreen(t) {
    const retry = this.button(t, "tc-retry", "Retry", false, (_e, cx) => this.detect(cx, true));
    switch (this.phase) {
      case "boot": return this.skeleton(t);
      case "no_space": return this.centered(t, "Open a project to chat with its team", "Emanci Chat follows the repository of your active space.");
      case "not_a_repo": return this.centered(t, "This folder isn't a Git repo", "Open a space inside a repository to join its room.", [retry]);
      case "no_remote": return this.centered(t, "No GitHub remote", "Add one to join a team room:", [], div().px(8).py(4).rounded(4).bg(t.surface).text_size(12).child("git remote add origin git@github.com:owner/repo.git"));
      case "unsupported_host": return this.centered(t, "Only github.com is supported right now", "This repository's remote points somewhere else.");
      case "no_server": return this.centered(t, "Emanci Chat needs a chat server", "This mod talks to a small server you run yourself (free on Cloudflare). Set it up with SELF-HOSTING.md (in the mod's repository), then put its address in:",
        [], div().px(8).py(4).rounded(4).bg(t.surface).text_size(12).child('~/.config/herdr-app/mods/team-chat/config.json  →  { "serverUrl": "https://…" }'));
      case "docked_elsewhere": return this.centered(t, "Emanci Chat is docked", "The chat is running as a panel in your layout, so this window stays idle.",
        [this.button(t, "tc-undock2", "Undock", true, () => this.undock()), this.button(t, "tc-closewin", "Close window", false, () => closeOverlay(props()?.overlay))]);
      case "signed_out": return this.centered(t, "Chat with the team on this repo", this.target ? `Detected ${this.target.owner}/${this.target.repo}. Sign in with GitHub to join. Access follows your real repository permissions.` : "Sign in with GitHub to join the room for your repository.",
        [this.button(t, "tc-signin", this.cfg.devLogin ? `Dev sign-in as ${this.cfg.devLogin}` : "Sign in with GitHub", true, (_e, cx) => this.signIn(cx))]);
      case "auth_device": {
        const d = this.device;
        return this.centered(t, "Enter this code on GitHub", `${d?.uri ?? ""}  ·  Only type it on github.com, and check that GitHub names the app you expect.`,
          [this.button(t, "tc-copy", this.copied ? "Copied — waiting for approval…" : "Copy code & open GitHub", true, (_e, cx) => { cx.write_to_clipboard(d.user_code); openGithub(cx, d.uri); this.copied = true; cx.notify(); }),
           this.button(t, "tc-cancel", "Cancel", false, (_e, cx) => { this.phase = "signed_out"; this.device = null; this.copied = false; cx.notify(); })],
          div().px(22).py(10).rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(28).font_semibold().child(d?.user_code ?? ""));
      }
      case "auth_error": return this.centered(t, "Couldn't sign in", this.authError ?? "", [this.button(t, "tc-again", "Try again", true, (_e, cx) => this.signIn(cx))]);
      case "no_access": return this.centered(t, "No access", `You don't have access to ${this.target?.owner}/${this.target?.repo} on GitHub.`, [this.button(t, "tc-r2", "Retry", false, (_e, cx) => { this.openRoom(this.target, cx); cx.notify(); })]);
      case "app_not_installed": return this.centered(t, `Emanci Chat isn't installed on ${this.target?.owner}`, "An org admin needs to install the GitHub App before private repositories can chat.",
        [...(isGithubUrl(this.installUrl) ? [this.button(t, "tc-install", "Open install page", true, (_e, cx) => openGithub(cx, this.installUrl))] : []),
         ...(inviteOwner(this.target?.owner, this.installUrl) ? [this.button(t, "tc-ownernote", this.inviteCopied ? "Copied. Send it to an org owner" : "Copy a note for an org owner", false, (_e, cx) => { cx.write_to_clipboard(inviteOwner(this.target.owner, this.installUrl)); this.inviteCopied = true; cx.notify(); })] : [])]);
      case "removed": return this.centered(t, "Removed from this room", "A moderator removed you from this room. If you think this is a mistake, ask a maintainer of the repository.");
      case "revoked": return this.centered(t, "Access removed", "You no longer have access to this repository, so its chat was closed.");
      case "outdated": return this.centered(t, "Update Emanci Chat", "This version of the mod is too old for the server.");
      default: return null;
    }
  }

  render(_cx) {
    const t = theme();
    const root = v_flex().id("team-chat").track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .size_full().bg(t.background).text_color(t.foreground)
      .on_size_change((s, cx) => { this.width = s.width; this.height = s.height; cx.notify(); })
      .child(this.header(t))
      .when(this.switcherOpen, (el) => el.child(this.switcher(t)))
      .when(this.statusMenu, (el) => el.child(this.statusPicker(t)))
      .when(Boolean(this.dockError), (el) => el.child(div().px(12).py(4).text_size(11).text_color(t.blocked).child(this.dockError)));
    if (this.phase !== "room") return root.child(this.stateScreen(t) ?? div());
    const showSide = this.sidebarOpen && (this.width ?? 780) >= 640;
    const banner = this.banner(t);
    return root
      .when(Boolean(this.note) && Boolean(this.target), (el) => el.child(this.noteStrip(t)))
      .when(Boolean(banner), (el) => el.child(banner))
      .child(h_flex().flex_1().min_h(0)
        .child(this.rs.status === "connecting" && !this.rs.messages.length ? this.skeleton(t) : this.timeline(t, null))
        .when(showSide && this.rs.status !== "connecting" && !this.profile && !this.modPane, (el) => el.child(this.sidebar(t)))
        .when(Boolean(this.profile) && !this.modPane, (el) => el.child(this.profilePane(t)))
        .when(this.modPane !== null && this.rs.me?.mod === true, (el) => el.child(this.modPaneView(t))))
      .child(this.composer(t));
  }
}
