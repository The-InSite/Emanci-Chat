// Minimal test client for the chat server (DEV_AUTH=1 on localhost). Shared by the abuse and load scripts.
export const mkApi = (BASE) => {
  const post = (path, body, token) => fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const login = async (name) => (await post("/auth/dev/login", { login: name })).json();
  const ticket = async (sess, room) => (await post("/rooms/ticket", { kind: "repo", ...room }, sess.access)).json();
  return { post, login, ticket };
};

export class Client {
  frames = []; waiters = []; closed = null; opened = false;
  /** Open a socket from a ticket. resolves once the upgrade finished or failed (opened=false). */
  static open(t, { v = 1 } = {}) {
    const c = new Client();
    const url = new URL(t.ws_url); url.searchParams.set("ticket", t.ticket); url.searchParams.set("v", String(v));
    c.ws = new WebSocket(url);
    c.ws.onmessage = (e) => { let f; try { f = JSON.parse(e.data); } catch { return; } c.frames.push(f); c.waiters = c.waiters.filter((w) => !w(f)); };
    c.ws.onclose = (e) => { c.closed = e; c.waiters.forEach((w) => w(null)); };
    return new Promise((res) => { c.ws.onopen = () => { c.opened = true; res(c); }; c.ws.onerror = () => res(c); });
  }
  static async join(api, sess, room, { welcomeMs = 3000 } = {}) {
    const c = await Client.open(await api.ticket(sess, room));
    if (!c.opened) throw new Error("upgrade refused");
    const t0 = Date.now(); c.send({ t: "hello", v: 1 }); c.welcome = await c.wait((f) => f.t === "welcome", welcomeMs); c.welcomeMs = Date.now() - t0;
    return c;
  }
  send(o) { this.ws.send(typeof o === "string" ? o : JSON.stringify(o)); }
  wait(pred, ms = 3000) {
    const hit = this.frames.find(pred); if (hit) { this.frames.splice(this.frames.indexOf(hit), 1); return Promise.resolve(hit); }
    return new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error("timeout; last frames " + JSON.stringify(this.frames.slice(-3)))), ms);
      this.waiters.push((f) => { if (f && pred(f)) { clearTimeout(to); this.frames.splice(this.frames.indexOf(f), 1); res(f); return true; } return false; });
    });
  }
  waitClose(ms = 3000) { return this.closed ? Promise.resolve(this.closed) : new Promise((res, rej) => { const to = setTimeout(() => rej(new Error("socket stayed open")), ms); this.waiters.push((f) => { if (f === null) { clearTimeout(to); res(this.closed); return true; } return false; }); }); }
  close() { try { this.ws.close(); } catch {} }
}
