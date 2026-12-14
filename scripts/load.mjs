// Load test against a running `wrangler dev` (DEV_AUTH=1): N people in ONE room.
// Usage: node scripts/load.mjs [baseUrl] [people=150] [messagesEach=4]
// Measures: join storm time, delivery latency of every message to every other person, and whether anything is lost.
// Local numbers show the room logic's behaviour, not Cloudflare's production capacity.
import { mkApi, Client } from "./lib/ws-client.mjs";

const BASE = process.argv[2] ?? "http://localhost:8787";
const N = Number(process.argv[3] ?? 150), PER = Number(process.argv[4] ?? 4);
const api = mkApi(BASE);
const room = { owner: "acme", repo: "load-" + Date.now().toString(36) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : NaN;
const mb = (n) => (n / 1048576).toFixed(0);

console.log(`server ${BASE}  ·  ${N} people, ${PER} messages each  ·  one room`);
const sessions = await Promise.all(Array.from({ length: N }, (_, i) => api.login(`load-${Date.now().toString(36)}-${i}`)));

// ---- join storm: everyone connects and says hello at once
const t0 = Date.now(); const people = []; let refused = 0;
await Promise.all(sessions.map(async (s) => {
  try { people.push(await Client.join(api, s, room, { welcomeMs: 60_000 })); } catch { refused++; }
}));
const joinMs = Date.now() - t0;
const wl = people.map((c) => c.welcomeMs);
console.log(`joined ${people.length}/${N} in ${joinMs} ms (${refused} refused) · time to welcome p50 ${pct(wl, 0.5)} ms, p95 ${pct(wl, 0.95)} ms, max ${wl.reduce((m, x) => Math.max(m, x), 0)} ms`);
await sleep(1000);

// ---- message fan-out: people send in waves, every other person must receive each message once
const sentAt = new Map(); const lat = []; let dup = 0;
const seen = people.map(() => new Set());
people.forEach((c, i) => { c.ws.addEventListener("message", (e) => {
  let f; try { f = JSON.parse(e.data); } catch { return; }
  if (f.t !== "msg.new") return;
  const at = sentAt.get(f.message.client_id); if (!at) return;
  if (seen[i].has(f.message.client_id)) { dup++; return; }
  seen[i].add(f.message.client_id); lat.push(Date.now() - at);
}); });

let sent = 0; const t1 = Date.now();
for (let wave = 0; wave < PER; wave++) {
  await Promise.all(people.map(async (c, i) => { await sleep((i * 7) % 400); const id = crypto.randomUUID(); sentAt.set(id, Date.now()); c.send({ t: "msg.send", client_id: id, body: `wave ${wave} from ${i}` }); sent++; }));
  await sleep(1200);                                   // stay under the per-user send limit
}
await sleep(2500);
const expected = sent * (people.length);               // the sender receives its own echo as msg.new too
const got = lat.length;
console.log(`sent ${sent} messages in ${Date.now() - t1} ms → ${got}/${expected} deliveries (${((got / expected) * 100).toFixed(2)}%), ${dup} duplicates`);
console.log(`delivery latency  p50 ${pct(lat, 0.5)} ms · p95 ${pct(lat, 0.95)} ms · p99 ${pct(lat, 0.99)} ms · max ${lat.reduce((m, x) => Math.max(m, x), 0)} ms`);

// ---- a late joiner still gets a sane welcome
const late = await Client.join(api, await api.login("late-" + Date.now()), room);
console.log(`late joiner welcome: ${late.welcome.backlog?.length ?? "?"} backlog messages, ${late.welcome.online?.length ?? "?"} online, ${late.welcome.members?.length ?? "?"} members listed`);
const alive = (await (await fetch(BASE + "/health")).json()).ok;
const closed = people.filter((c) => c.closed).length;
console.log(`sockets closed by the server during the run: ${closed}  ·  health: ${alive ? "ok" : "DOWN"}  ·  rss ${mb(process.memoryUsage().rss)} MB (client)`);
people.forEach((c) => c.close()); late.close();
const bad = !alive || refused > 0 || dup > 0 || got < expected * 0.999 || closed > 0;
console.log(bad ? "RESULT: problems seen" : "RESULT: ok");
process.exit(bad ? 1 : 0);
