// curl guard for downloads whose URL came from a server: https only (plain http just for a local dev server),
// redirects limited and kept on https, so a hostile server can't point us at file:// or a LAN address.
export function curlGuard(url) {
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(String(url));
  return ["--proto", local ? "=http,https" : "=https", "--proto-redir", "=https", "--max-redirs", "3"];
}
