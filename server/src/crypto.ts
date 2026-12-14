const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64u(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s: string): Uint8Array {
  const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32): string {
  return b64u(crypto.getRandomValues(new Uint8Array(bytes)));
}
export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- JWT (HS256) ----------------------------------------------------------------------------
const hmacKey = (secret: string, usage: ("sign" | "verify")[]) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, usage);

export async function signJWT(payload: Record<string, unknown>, secret: string, ttlSec: number, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  const body = { ...payload, iat, exp: iat + ttlSec };
  const head = b64u(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const data = `${head}.${b64u(enc.encode(JSON.stringify(body)))}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, ["sign"]), enc.encode(data));
  return `${data}.${b64u(sig)}`;
}

export async function verifyJWT<T = Record<string, any>>(token: string, secret: string, now = Date.now()): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const head = JSON.parse(dec.decode(unb64u(parts[0])));
    if (head.alg !== "HS256") return null; // never trust the token's own alg choice
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret, ["verify"]), unb64u(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const body = JSON.parse(dec.decode(unb64u(parts[1])));
    if (typeof body.exp !== "number" || body.exp * 1000 <= now) return null;
    return body as T;
  } catch { return null; }
}

/** Verify against the current secret first, then any previous ones (key rotation: old tokens stay valid until they expire). */
export async function verifyJWTAny<T = Record<string, any>>(token: string, secrets: (string | undefined)[], now = Date.now()): Promise<T | null> {
  for (const s of secrets) { if (!s) continue; const r = await verifyJWT<T>(token, s, now); if (r) return r; }
  return null;
}

// ---- AES-GCM for GitHub tokens at rest -----------------------------------------------------
async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(secret));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function encrypt(plain: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), enc.encode(plain));
  return `${b64u(iv)}.${b64u(ct)}`;
}
export async function decrypt(blob: string, secret: string): Promise<string | null> {
  const [iv, ct] = blob.split(".");
  if (!iv || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, await aesKey(secret), unb64u(ct));
    return dec.decode(pt);
  } catch { return null; }
}

/** Decrypt with the current key, then previous ones. `keyIndex > 0` means "re-encrypt me with the current key". */
export async function decryptAny(blob: string, keys: (string | undefined)[]): Promise<{ plain: string; keyIndex: number } | null> {
  let i = 0;
  for (const k of keys) { if (k) { const plain = await decrypt(blob, k); if (plain !== null) return { plain, keyIndex: i }; } i++; }
  return null;
}

export async function hmacSha256Hex(secret: string, data: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, ["sign"]), enc.encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
