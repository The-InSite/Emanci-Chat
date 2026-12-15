// One room's websocket: ticket → connect → hello → read loop, with reconnect.
// The Herdr websocket client exposes no close codes, so the server sends {t:"closing", code} first.
import { WebSocket } from "websocket";
import { PROTOCOL_VERSION } from "./protocol.js";
import { nextAction, reconnectDelay } from "./chat-state.js";

const decoder = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;
const PING = '{"t":"ping"}'; // the server auto-answers this exact string without waking the room

export class Connection {
  /**
   * @param {object} o
   * @param {import("./api.js").Api} o.api
   * @param {{kind:"repo"|"org", owner:string, repo?:string}} o.target
   * @param {(frame:object, cx:any)=>void} o.onFrame
   * @param {(status:string, cx:any)=>void} o.onStatus  connecting | live | reconnecting | offline
   * @param {(kind:string, err:any, cx:any)=>void} o.onFatal  no_access | app_not_installed | signed_out | revoked | outdated
   * @param {()=>number} o.getLastSeq
   * @param {()=>object|undefined} o.getPresence
   */
  constructor(o) { Object.assign(this, o); this.sock = null; this.stopped = false; this.lastRx = 0; this.attempt = 0; this.task = null; }

  start(cx) { this.task = cx.spawn(async (cx) => { await this.loop(cx); }); }

  stop() {
    this.stopped = true;
    try { this.sock?.close(); } catch { /* ignore */ }
    this.sock = null;
    try { this.task?.cancel(); } catch { /* ignore */ }
  }

  isLive() { return this.sock !== null && this.live === true; }

  send(frame) {
    if (!this.isLive()) return false;
    this.sock.write(JSON.stringify(frame)).catch(() => {});
    return true;
  }

  /** Called every second by the view: keepalive + dead-connection watchdog. */
  tick(now, cx) {
    if (!this.sock || !this.live) return;
    if (now - this.lastRx > 70_000) { try { this.sock.close(); } catch { /* ignore */ } return; }
    if (!this.lastPing || now - this.lastPing >= 25_000) { this.lastPing = now; this.sock.write(PING).catch(() => {}); }
  }

  sleep(cx, ms) { return new Promise((res) => cx.timer.after(ms, () => res())); }

  async loop(cx) {
    while (!this.stopped) {
      let closingCode;
      let sawWelcome = false;
      this.onStatus(this.attempt === 0 ? "connecting" : "reconnecting", cx);
      try {
        const t = await this.api.ticket(this.target);
        if (this.stopped) return;
        const url = new URL(t.ws_url);
        url.searchParams.set("ticket", t.ticket); url.searchParams.set("v", String(PROTOCOL_VERSION));
        const sock = await WebSocket.connect(url.toString());
        if (this.stopped) { sock.close().catch(() => {}); return; }
        this.sock = sock; this.live = false; this.lastRx = Date.now(); this.lastPing = Date.now();
        const hello = { t: "hello", v: PROTOCOL_VERSION, client: { name: "herdr-chat", version: "0.1.0" } };
        const last = this.getLastSeq(); if (last > 0) hello.last_seq = last;
        const pres = this.getPresence(); if (pres) hello.presence = pres;
        await sock.write(JSON.stringify(hello));

        for (;;) {
          const m = await sock.read();
          if (m === null || m === undefined) break;                       // closed
          this.lastRx = Date.now();
          const text = typeof m === "string" ? m : decoder?.decode(m);
          if (!text) continue;
          let f; try { f = JSON.parse(text); } catch { continue; }
          if (f.t === "pong") continue;
          if (f.t === "welcome") { sawWelcome = true; this.live = true; this.attempt = 0; this.onStatus("live", cx); }
          if (f.t === "closing") closingCode = f.code;
          if (f.t === "reauth_required") { try { await sock.close(); } catch { /* ignore */ } break; } // reconnect with a fresh ticket
          this.onFrame(f, cx);
        }
      } catch (e) {
        if (this.stopped) return;
        if (e?.code === "network") { this.onStatus("offline", cx); }
        else if (e?.status === 403 && e.code === "removed") return this.onFatal("removed", e, cx);
        else if (e?.status === 403 && (e.code === "app_not_installed" || e.code === "not_a_member")) return this.onFatal(e.code === "app_not_installed" ? "app_not_installed" : "no_access", e, cx);
        else if (e?.status === 401) return this.onFatal("signed_out", e, cx);
        else if (e?.status === 426) return this.onFatal("outdated", e, cx);
      }
      this.sock = null; this.live = false;
      if (this.stopped) return;
      const action = nextAction(closingCode);
      if (action === "revoked") return this.onFatal("revoked", null, cx);
      if (action === "removed") return this.onFatal("removed", null, cx);
      if (action === "outdated") return this.onFatal("outdated", null, cx);
      if (action === "retry_now") { this.attempt = 0; continue; }
      if (this.attempt === 0 && sawWelcome) this.onStatus("reconnecting", cx);
      const delay = reconnectDelay(this.attempt++);
      await this.sleep(cx, delay);
    }
  }
}
