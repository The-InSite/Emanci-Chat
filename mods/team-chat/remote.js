// Git remote parsing and room detection. Pure functions first (tested in remote.test.js),
// then the Herdr-facing detectRoom() which needs exec().

/**
 * @typedef {{ host: string, owner: string, repo: string }} Remote
 */

/**
 * Parse a git remote URL. Credentials in the URL are discarded and never returned.
 * @param {string} url
 * @returns {Remote | null}
 */
export function parseRemote(url) {
  if (typeof url !== "string") return null;
  const s = url.trim();
  if (!s) return null;

  // scp-like: git@github.com:owner/repo(.git)
  let m = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(s);
  if (m && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return make(m[1], m[2], m[3]);

  // ssh:// , https:// , git:// (optionally user[:token]@, optional port)
  m = /^(?:ssh|https?|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(s);
  if (m) return make(m[1], m[2], m[3]);

  return null;
}

function make(host, owner, repo) {
  host = host.toLowerCase();
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner)) return null;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  return { host, owner, repo };
}

/** `owner/repo` lowercased, the stable client-side key (server resolves the numeric id). */
export function roomKey(r) {
  return `${r.owner}/${r.repo}`.toLowerCase();
}

/**
 * Resolve the GitHub remote for a folder. `exec` is herdr's exec (injected for tests).
 * @returns {Promise<{ status: "ok", remote: Remote } | { status: "not_a_repo" | "no_remote" | "unsupported_host" }>}
 */
export async function detectRoom(exec, cwd, machine = null) {
  const opts = { cwd, on: machine, timeout: 5000 };
  let inside;
  try {
    inside = await exec("git", ["rev-parse", "--is-inside-work-tree"], opts);
  } catch {
    return { status: "not_a_repo" };
  }
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { status: "not_a_repo" };

  let url = "";
  const origin = await exec("git", ["remote", "get-url", "origin"], opts).catch(() => null);
  if (origin && origin.code === 0) url = origin.stdout.trim();
  if (!url) {
    const list = await exec("git", ["remote"], opts).catch(() => null);
    const first = list && list.code === 0 ? list.stdout.split("\n").map((x) => x.trim()).find(Boolean) : null;
    if (first) {
      const r = await exec("git", ["remote", "get-url", first], opts).catch(() => null);
      if (r && r.code === 0) url = r.stdout.trim();
    }
  }
  if (!url) return { status: "no_remote" };

  const remote = parseRemote(url);
  if (!remote || remote.host !== "github.com") return { status: "unsupported_host" };
  return { status: "ok", remote };
}
