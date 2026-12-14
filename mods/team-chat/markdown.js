// Prepares a chat body for TextView.markdown: highlights @mentions, neutralizes images.
// Code spans/fences are left untouched.
const CODE = /(```[\s\S]*?```|`[^`\n]+`)/;

export function prepareMarkdown(body) {
  return body.split(CODE).map((seg, i) => {
    if (i % 2 === 1) return seg;                         // code: verbatim
    return seg
      .replace(/!\[/g, "!\\[")                           // no remote images (tracking / IP leak)
      .replace(/(^|[^\w`@])@([A-Za-z0-9][A-Za-z0-9-]{0,38})(?![\w-])/g, "$1**@$2**");
  }).join("");
}

/** Bare owner/repo#123 references → markdown links to GitHub (only for the room's own owner). */
export function linkRefs(md, owner) {
  if (!owner) return md;
  return md.split(CODE).map((seg, i) => i % 2 === 1 ? seg : seg.replace(
    new RegExp(`(^|[^\\w/])(${owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[A-Za-z0-9._-]+)#(\\d+)`, "gi"),
    (_m, pre, repo, n) => `${pre}[${repo}#${n}](https://github.com/${repo}/pull/${n})`)).join("");
}
