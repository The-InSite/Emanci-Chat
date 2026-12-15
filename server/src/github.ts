// Thin GitHub client. `f` is injectable for tests.
import type { GhResp } from "./authz";

type F = typeof fetch;
const UA = { "User-Agent": "emanci-chat", Accept: "application/json" };

export async function deviceStart(clientId: string, f: F = fetch) {
  const r = await f("https://github.com/login/device/code", {
    method: "POST", headers: { ...UA, "Content-Type": "application/json" }, body: JSON.stringify({ client_id: clientId }),
  });
  const text = await r.text();
  try { return JSON.parse(text) as any; }
  catch { return { error: `http_${r.status}`, error_description: text.replace(/\s+/g, " ").slice(0, 120) }; }   // an HTML or empty answer: say what it was
}

export async function devicePoll(clientId: string, deviceCode: string, f: F = fetch) {
  const r = await f("https://github.com/login/oauth/access_token", {
    method: "POST", headers: { ...UA, "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, device_code: deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }),
  });
  return r.json() as Promise<any>;
}

export async function refreshGithubToken(clientId: string, clientSecret: string, refreshToken: string, f: F = fetch) {
  const r = await f("https://github.com/login/oauth/access_token", {
    method: "POST", headers: { ...UA, "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  return r.json() as Promise<any>;
}

export async function gh(path: string, token: string, f: F = fetch): Promise<GhResp> {
  const r = await f(`https://api.github.com${path}`, {
    headers: { ...UA, Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
  });
  let body: any;
  try { body = await r.json(); } catch { body = undefined; }
  return { status: r.status, body };
}
