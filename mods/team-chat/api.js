// HTTP client + session handling. Tokens live in this mod's localStorage (NOT shared()), which
// every other mod can read.
export class ApiError extends Error {
  constructor(status, code, extra = {}) { super(code); this.status = status; this.code = code; this.extra = extra; }
}

const KEY = "chat.session";

export class Api {
  /** @param {{getItem(k:string):string|null, setItem(k:string,v:string):void, removeItem(k:string):void}} storage */
  constructor(storage, getBase, fetchFn = (...a) => fetch(...a), now = () => Date.now()) {
    this.storage = storage; this.getBase = getBase; this.fetch = fetchFn; this.now = now; this.refreshing = null;
  }

  session() { try { return JSON.parse(this.storage.getItem(KEY) ?? "null"); } catch { return null; } }
  hasSession() { return Boolean(this.session()?.refresh); }
  user() { return this.session()?.user ?? null; }
  save(r) { this.storage.setItem(KEY, JSON.stringify({ access: r.access, refresh: r.refresh, exp: this.now() + r.expires_in * 1000, user: r.user })); }
  clear() { this.storage.removeItem(KEY); }

  async raw(path, { method = "POST", body, token } = {}) {
    let r;
    try {
      r = await this.fetch(this.getBase() + path, {
        method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new ApiError(0, "network"); }
    let j = null; try { j = await r.json(); } catch { /* empty body */ }
    if (!r.ok) throw new ApiError(r.status, j?.error ?? "internal", j ?? {});
    return j;
  }

  /** Pick up what another copy of the mod (window / dock) wrote, if the storage can be re-read. */
  async resync() { try { await this.storage.reload?.(); } catch { /* keep what we have */ } }

  /**
   * A valid access token, refreshing (single-flight) when it expires within a minute.
   * Refresh tokens are single-use and the server revokes the whole session if one is replayed, so before using
   * one we re-read the shared storage (another copy may have rotated it) and before giving up we do it again.
   */
  async access() {
    let s = this.session();
    if (!s) throw new ApiError(401, "unauthorized");
    if (s.exp - this.now() > 60_000) return s.access;
    if (!this.refreshing) {
      this.refreshing = (async () => {
        await this.resync();
        s = this.session();
        if (!s) throw new ApiError(401, "unauthorized");
        if (s.exp - this.now() > 60_000) return s.access;          // someone else already refreshed
        const sent = s.refresh;
        try {
          const r = await this.raw("/auth/refresh", { body: { refresh: sent } });
          this.save(r); await this.storage.flush?.();               // make the new token visible before anyone else reads
          return r.access;
        } catch (e) {
          if (e.status === 401) {
            await this.resync();
            const now = this.session();
            if (now && now.refresh !== sent) return now.access;     // another copy rotated it while we were asking
            this.clear();
          }
          throw e;                                                    // network errors keep the session
        }
      })().finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  }

  async authed(path, body) {
    try { return await this.raw(path, { body, token: await this.access() }); }
    catch (e) {
      if (e.status === 401 && e.code === "unauthorized" && this.session()) {  // access token rejected: try one refresh
        const s = this.session(); s.exp = 0; this.storage.setItem(KEY, JSON.stringify(s));
        return this.raw(path, { body, token: await this.access() });
      }
      throw e;
    }
  }

  async devLogin(login) { const r = await this.raw("/auth/dev/login", { body: { login } }); this.save(r); return r.user; }
  deviceStart() { return this.raw("/auth/device/start"); }
  async devicePoll(device_code) {
    const r = await this.raw("/auth/device/poll", { body: { device_code } }).catch((e) => {
      if (e.status === 400 && e.extra?.status === "failed") return e.extra; throw e;
    });
    if (r.status === "ok") this.save(r);
    return r;
  }
  roster(target) { return this.authed("/rooms/roster", target); }
  profile(target, user_id) { return this.authed("/rooms/profile", { ...target, user_id }); }
  imageUpload(target) { return this.authed("/rooms/image-upload", target); }
  imageUrl(target, id) { return this.authed("/rooms/image-url", { ...target, id }); }
  ticket(target) { return this.authed("/rooms/ticket", target); }
  async logout() { try { await this.authed("/auth/logout"); } catch { /* best effort */ } this.clear(); }
}
