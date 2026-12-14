// curl guard for downloads whose URL came from a server: https only (plain http just for a local dev server),
// redirects limited and kept on https, so a hostile server can't point us at file:// or a LAN address.
export function curlGuard(url) {
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(String(url));
  return ["--proto", local ? "=http,https" : "=https", "--proto-redir", "=https", "--max-redirs", "3"];
}

// Strict shapes for every value that ends up in a program argument or a file path. Nothing here starts with "-".
export const IMAGE_ID_RE = /^[0-9a-f]{32}$/;
export const isImageId = (v) => typeof v === "string" && IMAGE_ID_RE.test(v);
export const isOwner = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(v);
export const isRepoName = (v) => typeof v === "string" && /^[A-Za-z0-9_.][A-Za-z0-9._-]{0,99}$/.test(v) && v !== "." && v !== "..";
export const isPosInt = (v) => Number.isSafeInteger(v) && v > 0 && v < 1e9;
/** True when a server-supplied URL may be fetched by curl: https, or plain http to a local dev server. */
export const isFetchableUrl = (u) => /^https:\/\/[^\s/]+\//.test(String(u)) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(String(u));

/** Links the mod will open for you: GitHub pages only (a server could otherwise send you anywhere). */
export const isGithubUrl = (u) => /^https:\/\/github\.com\/[^\s]*$/.test(String(u));
/** The only address the GitHub device flow uses. */
export const isDeviceUri = (u) => /^https:\/\/github\.com\/login\/device\/?$/.test(String(u));
export const openGithub = (cx, u) => { if (isGithubUrl(u)) cx.open_url(u); };
