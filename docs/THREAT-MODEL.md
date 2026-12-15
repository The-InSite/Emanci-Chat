# Threat model

What we protect, who we protect it from, where trust sits, and what is knowingly left open.
Last reviewed: 14 December 2026. Review it whenever a feature changes who can see or send what.

## What is worth protecting

| Asset | Why it matters |
|---|---|
| Messages, attachments, images in a room | Often discuss private code and plans |
| GitHub tokens (user-to-server) | Let the holder act as that person on GitHub, within the app's permissions |
| Session and refresh tokens | Let the holder use the chat as that person |
| Server secrets (`JWT_SECRET`, `TOKEN_ENC_KEY`, webhook secret, GitHub client secret) | Forge sessions, decrypt tokens, forge webhooks |
| Each person's computer | The mod runs with their user's permissions |
| Who is in which repo's room (presence, rosters) | Reveals who works on what |

## Who we worry about

1. **A stranger on the internet** with no account: tries the API, sockets and webhook endpoint.
2. **A GitHub user without access to a repo** who tries to join its room or read its images.
3. **A person who has just lost access** (removed from a repo or org) and tries to keep or regain it.
4. **A member who misbehaves**: floods, spoofs another member, shares something hostile.
5. **A hostile or compromised chat server** (the mod talks to whatever `serverUrl` says).
6. **A hostile repository**: files, remotes and branch names an attacker controls on a teammate's machine.
7. **The operator** (whoever runs the server). This one is *not* defended against: see "Not protected".

## Trust boundaries

```
 GitHub  ◀── user token ──  Worker (auth, tickets)  ──▶  Room (Durable Object: one per repo)
   ▲                           ▲                              ▲
   │ webhooks (signed)         │ HTTPS + short-lived JWTs     │ WebSocket, ticket-authenticated
   │                           │                              │
   └───────────────────────────┴──── the mod on each person's machine (untrusted input: everything the server and other members send)
```

- The room never trusts the client's idea of who it is: identity comes from a signed, single-use, 60-second ticket.
- The client never trusts the server blindly for things that touch the local machine: file names, URLs it downloads from or opens, and the shape of every value that reaches a program argument are validated (see mitigations).

## Threats and what answers them

| # | Threat | Mitigation | Evidence |
|---|---|---|---|
| T1 | Join a room without access | Access is decided from GitHub with the person's own token, on every ticket; "no access" and "doesn't exist" look identical | `server/test/access.test.ts` (matrix, no-leak parity) |
| T2 | Keep or regain access after removal | Webhook revokes live sockets; new tickets skip the access cache; live sockets re-authenticate every 30 min | `access.test.ts` (removal), `scripts/abuse.mjs` |
| T3 | Steal or forge a socket ticket | HS256 only, `alg` pinned, single use, 60 s life, bound to user and room, other token types rejected | `scripts/abuse.mjs` (tickets) |
| T4 | Steal GitHub tokens from the database | AES-GCM at rest, key held only as a Worker secret; rotation supported | `test/hardening.test.ts`, `crypto.test.ts` |
| T5 | Replay a stolen refresh token | Single use; a replay revokes the whole session family | `scripts/e2e.mjs` |
| T6 | Flood the API or a room | Per-user token buckets (send, edit, react, typing, presence, history, read), abuse disconnect, cross-instance limits on sign-in endpoints, frame cap 16 KB | `scripts/abuse.mjs`, `engine.test.ts` |
| T7 | Decompression-bomb image | Uploads rejected above 16 megapixels or 8000 px on a side, besides the 1.5 MB cap; type decided by magic bytes | `hardening.test.ts` |
| T8 | Script or link injection through messages | No raw HTML; images in markdown neutralised; only `https`, `http`, `mailto` links stay clickable | `test/mod/links-files.test.js` |
| T9 | A server (or teammate) steers the mod to leak or damage local files | Download and upload URLs must be https (local dev excepted), redirects capped; image ids from the server must be 32 hex characters before they become file names; `/file` refuses symlinks and submodules | `test/mod/security.test.js` |
| T10 | Phishing through the sign-in screen | The mod opens only `https://github.com/login/device`, and only github.com pages elsewhere; the screen tells people to check the app name | `test/mod/security.test.js` |
| T11 | Option injection into `gh` and `git` | Strict shapes for owner, repo, numbers, paths; literal pathspecs | `test/mod/security.test.js` |
| T12 | Forged or oversized webhooks | Constant-time HMAC check, 2 MB cap before parsing, non-object JSON rejected, handlers never throw on odd payloads | `scripts/abuse.mjs`, `hardening.test.ts` |
| T13 | Local sign-in file read by other users on the machine | File mode 600 after every write | live check, `test/mod/security.test.js` |
| T14 | `DEV_AUTH` left on in production | Dev login also requires a loopback request address | `scripts/e2e.mjs` and a manual 404 check on production |
| T15 | Data kept longer than promised | Daily prune: 30 days or 5,000 messages; deleting a message deletes its images | `test/retention.test.ts` |

## Not protected (by design, said plainly)

- **The operator can read everything.** Messages are not end-to-end encrypted. Choose a host you trust, or host it yourself.
- **The mod is trusted code.** Like every Herdr mod it runs with the user's permissions. Install a tagged release and read the diff.
- **A member can share anything they can see**, including screenshots, and can copy what they read. Deleting a message does not retrieve a copy someone already made.
- **Secrets pasted into chat.** `/term` and `/code` warn about common credential shapes, but pattern matching misses things.

## Known gaps and limits (open)

| Gap | Effect | Possible fix |
|---|---|---|
| Account deletion (`DELETE /me`) removes the account, sessions and tokens but **not** the person's old messages in rooms | A erasure request cannot be fully honoured by the product; messages expire after 30 days anyway | Track which rooms each account used, and erase there too |
| Live sockets re-check access every 30 minutes (plus the revoke webhook) | A change that GitHub does not announce (for example a team change) takes up to 30 minutes + 1 minute to apply | Shorter interval, or subscribe to more webhook events |
| Image links last 10 minutes once issued | A person removed within that window can still open an image link they already hold | Shorter link life, or check membership in the image route |
| Access answers are cached for 60 seconds for roster and image links (not for tickets) | Brief delay for those two read-only paths | Bypass the cache there too, at a GitHub API cost |
| A very large simultaneous crowd: a join announces itself to everyone, so cost grows with the square of the crowd | Local test: 150 people comfortable; 300 slow (seconds); 500 very slow. Nothing lost or crashed | Batch presence updates |
| Per-instance IP limiter is a best-effort fallback; only the sign-in endpoints have a shared limit | A determined attacker spreading requests gets more than the nominal limit on the other routes | Cloudflare rate-limiting rules in front of the Worker |
| Moderation is basic: maintainers and admins can delete others' messages, mute people (the app offers 1 hour or 24 hours) and remove them from the room; every action is logged for 90 days. Anyone can report a message (spam, abusive, private info, other) and moderators see the open reports and the log in the app. Moderators cannot be muted or removed (GitHub decides who they are); there is no appeal flow and no way to remove a person's older messages in one step | A removed person can still read the room on GitHub if they have access there, and can only be kept out of the room itself; a person removed from the repo on GitHub is disconnected within 30 minutes | Add bulk removal of one person's messages and an appeal path before hosting for strangers |
| The hello timeout is 5 s in production but about 15 s on `wrangler dev` | Local only | None needed |
| Not independently reviewed | This document is our own analysis | Outside penetration test before hosting other organisations |

## How to re-check

```
cd server && npm test                      # unit tests, including the access matrix and retention on a real SQLite
cd .. && node --test test/mod/*.test.js    # mod tests
# with `npx wrangler dev` running in server/:
node scripts/e2e.mjs                       # 27-step end-to-end run
node scripts/abuse.mjs                     # socket and webhook abuse checks
node scripts/load.mjs http://localhost:8787 150 4
```
