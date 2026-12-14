// @mention autocomplete: pure logic, unit-tested. Offsets are UTF-16 (what the Textarea reports).

/** The "@query" being typed right before the cursor, or null. `start` is the index of the "@". */
export function mentionQuery(text, cursor) {
  const before = text.slice(0, cursor);
  const m = /(^|[\s(])@([A-Za-z0-9-]{0,39})$/.exec(before);
  return m ? { start: cursor - m[2].length - 1, query: m[2] } : null;
}

/**
 * Best matches first: logins that start with the query, then ones that contain it; within a group
 * people online now, then most recently seen, then alphabetical. You are never suggested to yourself.
 * @param people [{user_id, login, ...}]   @param online Set of user_ids connected right now
 */
export function rankCandidates(people, query, { meId = null, online = new Set(), limit = 6 } = {}) {
  const q = query.toLowerCase();
  const seen = new Set(); const out = [];
  for (const p of people) {
    if (!p.login || p.user_id === meId || seen.has(p.user_id)) continue;
    seen.add(p.user_id);
    const l = p.login.toLowerCase();
    const at = q ? l.indexOf(q) : 0;
    if (at < 0) continue;
    out.push({ p, group: at === 0 ? 0 : 1, on: online.has(p.user_id) ? 0 : 1 });
  }
  out.sort((a, b) => a.group - b.group || a.on - b.on || (b.p.last_seen ?? -1) - (a.p.last_seen ?? -1) || a.p.login.localeCompare(b.p.login));
  return out.slice(0, limit).map((x) => ({ ...x.p, online: x.on === 0 }));
}

/** Text after choosing `login`: "@que|" → "@login |". Returns the replacement range and text. */
export function mentionEdit(q, cursor, login) {
  return { range: { start: q.start, end: cursor }, text: `@${login} ` };
}
