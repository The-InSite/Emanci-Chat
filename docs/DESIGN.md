# Herdr Team Chat Mod — DESIGN.md

Real-time, repo-scoped team chat inside Herdr App. Rooms are derived from the Git remote of the active space; access is gated by real GitHub permissions.

Status: v1 spec, ready for implementation in OpenCode.
Legend: **[ASSUMPTION]** = Herdr API detail not verified; confirm in Phase 0 spike before building on it.

---

## 0. Decisions (defaults — change here first if you disagree)

| # | Decision | Default | Why |
|---|----------|---------|-----|
| D1 | Backend | Cloudflare Workers + Durable Objects (SQLite-backed) + D1 | One DO per room = WS fan-out, presence, history in one place. No servers. |
| D2 | GitHub auth | **GitHub App** (user-to-server tokens) with Device Flow enabled | Least privilege: only `Metadata: read` (+ `Members: read` for org). No `repo` scope. Private repo only reachable where the org installed the App. |
| D3 | Rooms v1 | `repo` room and `org` room per detected remote. No DMs, no threads, no channels. | Smallest thing that is useful. DM/thread fields reserved in schema. |
| D4 | Public repos | Room exists, but joining requires the user to have **push** (write) access or org membership. Not "any GitHub user". | Prevents drive-by spam in public repos. Configurable server-side (`PUBLIC_REPO_MIN_PERMISSION`). |
| D5 | History | Last 30 days, max 5,000 messages per room, then pruned. Own messages editable/deletable (soft delete). | Chat, not an archive. Cheap to store. |
| D6 | Branch presence | Off by default. Opt-in toggle, stored locally. Only branch name is shared, never path/cwd. | Privacy. |
| D7 | Window model | Floating window (`key: "team-chat"`, `keep: true`) opened by hotkey/palette, plus a status-bar unread badge. Dock panel is Phase 2. | Floating window is the confirmed API; docking unverified. |
| D8 | Token storage | Mod stores only the **Herdr-Chat session token** (our JWT), never the GitHub token. | Smaller blast radius. |

---

## 1. Product & UX

### 1.1 Mental model
- One **Room** = one GitHub repo (`repo:owner/name`) or one org (`org:owner`).
- Active Herdr space → detected remote → current room. Switching spaces switches room; the window stays open.
- User always sees: *which room am I in, am I connected, who is here, what's unread*.

### 1.2 Room detection
1. On mod start and on every `focused()` space/tab change (debounced 250 ms), take `focused().cwd`.
2. Run `exec("git", ["-C", cwd, "remote", "get-url", "origin"])` (fallback: first remote from `git remote`).
3. Parse (`parseRemote`) these forms → `{host, owner, repo}`:
   - `git@github.com:owner/repo.git`
   - `https://github.com/owner/repo(.git)`
   - `ssh://git@github.com/owner/repo.git`
   - `https://<token>@github.com/...` (strip credentials; never log or send them)
4. Non-`github.com` host → state `UNSUPPORTED_HOST` (GHES is out of scope v1).
5. Normalize `owner`/`repo` to lowercase for room IDs; keep original casing for display.
6. Cache result per `cwd` for 60 s; invalidate on `focused()` change. Worktrees and subdirs resolve correctly because `-C cwd` is used.
7. Multiple spaces on the same repo share one room.

Room switch behavior: keep WS connections to **recently used rooms** (max 3 live sockets, LRU) so unread counts and mentions work for background repos; close the oldest beyond that.

### 1.3 Layout (floating window)

Default size **780 × 560**, min **520 × 360**. Single window, three regions.

```
┌─────────────────────────────────────────────────────────────────────┐ 
│ HEADER  h=40                                                        │
│ ● herdr-app/herdr  [Repo|Org]      3 online ▾        ⚙   ✕         │
├───────────────────────────────────────────────────┬─────────────────┤
│ TIMELINE  flex-1                                  │ PEOPLE  w=200   │
│                                                   │ (collapsible,   │
│  ── Today ──────────────────────────────────      │  hidden < 640px)│
│  ◉ ana  10:41                                     │ ONLINE — 3      │
│    anyone looked at the flaky test?               │ ● ana   main    │
│  ◉ bo   10:42                                     │ ● bo    fix/ws  │
│    @ana yes, `retry_on_flake` is wrong:           │ ● you           │
│    ┌ src/net/ws.js:142 ──────────────┐            │ OFFLINE — 2     │
│    │ let t = backoff(n);             │            │ ○ cy            │
│    └─────────────────────────────────┘            │ ○ di            │
│  ── New ────────────────────────────              │                 │
│  ◉ cy   10:50  …                                  │                 │
│                                                   │                 │
├───────────────────────────────────────────────────┴─────────────────┤
│ typing: ana…                                              (h=18)    │
│ COMPOSER  min h=56, max h=160 (autogrow)                            │
│ ┌─────────────────────────────────────────────────────┐ [↵ Send]   │
│ │ Message #herdr…       📎 ⎇ ⌗                        │             │
│ └─────────────────────────────────────────────────────┘             │
└─────────────────────────────────────────────────────────────────────┘
```

Dimensions (px, logical):

| Element | Spec |
|---|---|
| Header | h 40, px 12, `border-b` 1 `border` |
| Room switcher (Repo / Org) | `Tabs`, segmented, h 24, rounded 6, text 12 |
| Connection dot | 8×8 circle, left of room name |
| Presence summary button | opens `Popover` with the people list when sidebar hidden |
| People sidebar | w 200 fixed, `border-l`, bg `surface`; row h 28, avatar 18 |
| Timeline | `v_virtual_list` inside `overflow_y_scrollbar`; padding px 12, py 8 |
| Message group | avatar 28 (left), gap 8; header line h 18; body text 13/20; grouped if same author within 5 min |
| Message row hover | bg `hover`, shows action bar (react-less v1: Reply-quote, Copy, Edit/Delete for own) top-right, h 24 |
| Day divider | h 24, centered label 11, line `border` |
| "New messages" divider | accent line + label 11, scrolls into view on open |
| Jump-to-latest pill | bottom-center of timeline, h 28, rounded full, shown when > 1 screen from bottom |
| Typing line | h 18, text 11, `muted`, reserved space (no layout jump) |
| Composer | `Input` multiline, px 10 py 8, rounded 8, 1px `border`, focus ring `accent` |
| Composer buttons | icon buttons 24×24: attach context (⎇ branch, ⌗ file:line, PR), send |

Responsive: width < 640 → sidebar hidden, presence in header `Popover`. Height < 420 → typing line merges into composer placeholder.

### 1.4 Theme tokens (all from `herdr.theme()`; no hard-coded hex)

| Use | Token |
|---|---|
| Window bg | `background` |
| Sidebar, code block bg | `surface` |
| Header/composer chrome | `chrome` |
| Message action bar, popovers | `raised` |
| Row hover | `hover` |
| Borders, dividers | `border` |
| Body text | `foreground` |
| Timestamps, placeholders, typing | `muted` |
| Mentions of me, unread divider, focus ring, send button | `accent` |
| Mention chip bg (others) | `accent` @ 12% alpha **[ASSUMPTION: alpha helper]**, else `hover` |
| Online dot | semantic success if exposed, else fixed `#3fb950` light-safe fallback in one constant |
| Error banner | semantic danger if exposed, else fallback constant |

Typography: UI font 13/20 body, 12 meta, 11 captions; code uses Herdr's monospace at 12/18. Author name 13 semibold; the author color is the avatar fallback color derived from `hash(login) % 8` over a fixed 8-hue palette tuned for both themes (only for avatar fallback and name tint, never for state).

Visual hierarchy: (1) message body, (2) author + room name, (3) timestamps/presence/typing. Chrome stays quiet; accent used only for "things that need me" (mentions, unread, send).

### 1.5 Message formatting (client-rendered, no HTML)
Mini-markdown subset, parsed to GPUI elements by `render/markdown.ts`:
- `` `inline code` `` → mono span, `surface` bg, rounded 3, px 4
- fenced ```` ```lang ```` blocks → mono block, `surface` bg, rounded 6, p 8, horizontally scrollable, "Copy" button on hover; no syntax highlighting v1 (language label only)
- `**bold**`, `_italic_`, `~~strike~~`
- `@login` → mention chip; resolves against room member cache; unknown login renders plain
- URLs → clickable (`cx.open_url`), `https?` only; GitHub PR/issue/commit URLs render as compact chip `owner/repo#123` (no title fetch v1)
- **Context attachments** (structured, not parsed from text): `branch`, `file_line`, `pr`. Rendered as a card under the body.
- No images/files v1 (see Non-goals).

### 1.6 Quick actions (composer toolbar + slash commands)
| Action | Slash | Result |
|---|---|---|
| Share branch | `/branch` | Attachment `{kind:"branch", name, sha7}` from `panes()` of the focused pane. |
| Share file:line | `/here` | Attachment `{kind:"file_line", path (repo-relative), line, sha7, snippet?}`. **[ASSUMPTION]** Herdr exposes editor file/line; if not, prompts for pasted `path:line`. Snippet = clipboard text if user chooses "include selection". Path is made repo-relative; absolute paths never leave the machine. |
| Share PR | `/pr` | Runs `exec("gh", ["pr","view","--json","url,number,title"])`; if `gh` absent, falls back to prompting for a URL. |
| Open on GitHub | click card | `cx.open_url` to blob/PR URL pinned to sha. |
| Mention picker | `@` | Popover above composer, filter as you type, ↑/↓ + Tab/Enter. |
| Code block | `/code` or ``` | Inserts fenced block, cursor inside. |
| Shrug etc. | none | Not in v1. |

Attachments are previewed as chips above the input and removable before send.

### 1.7 Keyboard shortcuts
Global (registered via the mod's hotkey API **[ASSUMPTION]**; also in Command Palette):

| Keys | Action |
|---|---|
| `Cmd/Ctrl+Shift+M` | Toggle Team Chat window (focus composer on open) |
| `Cmd/Ctrl+Shift+U` | Open chat and jump to oldest unread/mention |

In window:

| Keys | Action |
|---|---|
| `Enter` | Send |
| `Shift+Enter` | Newline |
| `Esc` | Close popover → blur composer → close window (in that order) |
| `↑` (empty composer) | Edit my last message |
| `Cmd/Ctrl+K` | Room switcher (Repo / Org / recent rooms) |
| `Cmd/Ctrl+[` / `]` | Previous / next room |
| `Cmd/Ctrl+\` | Toggle people sidebar |
| `Cmd/Ctrl+Shift+B` / `L` / `P` | Attach branch / file:line / PR |
| `PgUp/PgDn`, `Cmd+↑/↓` | Scroll timeline / jump to top/bottom |
| `Cmd/Ctrl+,` | Settings popover |

### 1.8 Notifications
- `notify()` toast + optional `playSound()` when: you are @mentioned, or **any** message arrives in a room while the window is closed/unfocused and that room's mode is "all".
- Per-room mode: `mentions` (default) | `all` | `mute`. Org room default `mute` except mentions.
- Suppress toast when window is focused and timeline is at bottom.
- Coalesce: max 1 toast per room per 10 s; second shows "N new messages".
- Toast click → open window at that message (if API supports click handler **[ASSUMPTION]**; else just open).
- Unread badge: count shown on header tabs per room; total on status-bar item **[ASSUMPTION: status item API]**, else in window title.
- Do Not Disturb setting (1 h / until tomorrow) in settings.

### 1.9 States (every screen must implement all)

| State | Trigger | UI |
|---|---|---|
| `NO_SPACE` | No focused space | Centered: "Open a project to chat with its team." |
| `NOT_A_REPO` | cwd not in git | "This folder isn't a Git repo." + [Retry] |
| `NO_REMOTE` | No `origin` | "Add a GitHub remote to join a team room." + shows `git remote add` hint, copy button |
| `UNSUPPORTED_HOST` | non-github.com | "Only github.com is supported right now." |
| `SIGNED_OUT` | no session | Welcome card: [Sign in with GitHub] |
| `AUTH_DEVICE` | device flow running | Shows large user code (mono 24, letter-spaced), [Copy code & open GitHub] (writes clipboard + `open_url(verification_uri)`), countdown, [Cancel]. Polls at `interval`. |
| `AUTH_ERROR` | denied/expired | Reason + [Try again] |
| `CHECKING_ACCESS` | minting room ticket | Skeleton timeline + "Checking access to owner/repo…" |
| `NO_ACCESS` | server 403 `not_a_member` | "You don't have access to owner/repo on GitHub." |
| `APP_NOT_INSTALLED` | server 403 `app_not_installed` | "Team Chat isn't installed on owner. Ask an org admin to install it." + [Open install page] (+ copy link) |
| `CONNECTING` | WS opening | Dot amber pulse-free (static amber), timeline shows cached history dimmed |
| `LOADING_HISTORY` | initial sync | 6 skeleton message rows (avatar circle + 2 bars, `hover` color) |
| `EMPTY_ROOM` | zero messages | "No messages yet. Say hi 👋" + hint list of `/branch`, `/here`, `@` |
| `LIVE` | connected | Green dot |
| `RECONNECTING` | socket lost | Amber dot + banner h 24 "Reconnecting… (retry in 4s)"; composer stays enabled; sends are queued with `pending` state (clock icon) up to 20 messages / 2 min |
| `OFFLINE` | no network | Grey dot, banner "Offline"; same queue |
| `SEND_FAILED` | ack error | Message shows red "Failed — Retry · Delete" |
| `RATE_LIMITED` | server `rate_limited` | Composer shows inline "Slow down — retry in Ns", disabled until ready |
| `REAUTH` | 4401 close | Silent token refresh; if refresh fails → `SIGNED_OUT` with banner "Session expired" |
| `REVOKED` | membership removed | Room replaced by `NO_ACCESS`; cached history for that room is purged locally |
| `VERSION_UNSUPPORTED` | server 426 | "Update Team Chat mod" banner, read-only |

### 1.10 Edge cases
- Remote URL changes mid-session (renamed repo): GitHub redirects; server resolves to canonical `repo_id` (numeric GitHub id) — room identity is the **numeric repo id**, name is display only. Renames keep history.
- Forks: separate repo → separate room. Optional "Upstream room" link is out of scope.
- Monorepo, many spaces: shared room, no change.
- Same user, two Herdr windows/machines: both connect; server dedupes presence by `user_id` (multi-device = one avatar, set of `connections`). Read cursor syncs (latest wins).
- Clock skew: ordering uses server `seq`, never client time.
- Edit/delete race: last write by `seq` wins; tombstones kept 30 d.
- Long message > 4,000 chars: composer counter turns warning color at 3,500; send blocked at 4,000.
- Paste of huge text: offered as "Convert to snippet" (a code block capped at 20 KB / 400 lines).
- Mentions of someone who isn't in the room: plain text, no notify.
- Mention rendering of my own login → accent bg, bold.
- Window closed while sending: queue persists in `shared()` until flushed.
- Secrets in messages: client-side regex warning (AWS keys, GitHub tokens `gh[pousr]_…`, private key headers) → confirm "This looks like a secret. Send anyway?" (never block, just warn).
- Emoji: native text, no picker v1.
- Unread across restarts: `last_read_seq` per room stored locally and on server.
- Large rooms: presence list capped at 200 rendered (virtualized), count shown exactly.
- Right-to-left text: render with default text direction; no special handling.
- Accessibility: all actions keyboard reachable; focus order header → timeline → composer; tooltips on icon buttons; contrast uses theme tokens only.

### 1.11 Settings (stored via `setShared("chat.settings")`)
```ts
{
  sharePresenceBranch: false,        // D6
  notifyMode: { default: "mentions", perRoom: { [roomId]: "mentions"|"all"|"mute" } },
  sound: true,
  dndUntil: null,                    // epoch ms
  sidebarOpen: true,
  windowSize: { w: 780, h: 560 },
  serverUrl: "https://chat.example.workers.dev"   // overridable for self-hosting
}
```

### 1.12 Non-goals (v1)
DMs, threads, reactions, file/image upload, voice, search (beyond in-memory find), message pinning, GHES, bots/webhooks, end-to-end encryption, read receipts per message, custom emoji, editing history display.

---

## 2. Architecture

```
Herdr mod (GPUI/JS)
   │  HTTPS  (auth, ticket, history)           ┌──────────────────────┐
   ├──────────────────────────────────────────▶│ Worker "api"         │──▶ GitHub API
   │  WSS   (realtime)                         │  Hono router         │     (device flow,
   └──────────────────────────────────────────▶│  routes → DO stub    │      repo/org checks)
                                               └─────────┬────────────┘
                                                         │ idFromName(room_id)
                                               ┌─────────▼────────────┐
                                               │ Durable Object       │
                                               │ RoomDO (SQLite)      │
                                               │ • WS hibernation API │
                                               │ • messages, presence │
                                               │ • rate limits        │
                                               └──────────────────────┘
                                   D1: users, sessions (hashed refresh), github_tokens (encrypted), room_registry
```

Stack: TypeScript, Hono, `wrangler`, Cloudflare Durable Objects with **SQLite storage** and **WebSocket Hibernation API** (idle rooms cost ~nothing), D1 for global tables, Zod for schemas shared between mod and server (`packages/protocol`).

Alternative if CF is a no-go: Fly.io single Node process with `ws` + SQLite/Postgres; protocol unchanged. Keep `RoomDO` logic behind a `RoomEngine` interface so it can be ported.

### 2.1 Identity & IDs
- `user_id`: GitHub numeric user id (string). `login` is display and may change; the server refreshes it at each login/refresh.
- `room_id`: `repo:<github_repo_numeric_id>` or `org:<github_org_numeric_id>`. The client sends `owner/repo`; the server resolves the numeric id through GitHub (cached in `room_registry` for 10 min) so that renames and case don't matter.
- `message_id`: ULID (client-generated `client_id` UUID for idempotency + server `seq` integer per room).

### 2.2 Authentication — GitHub Device Flow

Setup: one GitHub App ("Herdr Team Chat"), **Enable Device Flow** on, permissions: *Repository → Metadata: read*, *Organization → Members: read*. User-to-server token expiration enabled (8 h, refresh 6 mo). Public install link documented in README.

Flow:
1. Mod → `POST /auth/device/start` → server calls `POST https://github.com/login/device/code` with `client_id` → returns `{device_code, user_code, verification_uri, expires_in, interval}`. (`device_code` returned to client; it is not a secret that grants anything without user approval, but treat as opaque.)
2. Mod shows code, writes `user_code` to clipboard, `open_url(verification_uri)`.
3. Mod polls `POST /auth/device/poll {device_code}` every `interval` s (+ 1 s on `slow_down`). Server proxies to `https://github.com/login/oauth/access_token`.
4. On success the server: fetches `GET /user`; upserts `users`; stores GitHub access+refresh token **AES-GCM encrypted** with `TOKEN_ENC_KEY` secret in D1 `github_tokens`; creates a Herdr-Chat session:
   - `access` JWT (HS256 or EdDSA), TTL **30 min**, claims `{sub: user_id, login, sid}`
   - `refresh` opaque 256-bit random, TTL 30 days, stored **hashed (SHA-256)**, rotated on each use (reuse detection → revoke session family).
5. Mod stores `{access, refresh}` via `setShared("chat.session", …)`. **[ASSUMPTION: `shared` isn't readable by other mods; if it is, move to OS keychain API or encrypt with a per-install key]**.
6. `POST /auth/refresh {refresh}` → new pair. On refresh the server re-checks that the GitHub token still works (`GET /user`); if GitHub says revoked → session dead.
7. `POST /auth/logout` revokes session and deletes the encrypted GitHub token.

The mod never sees a GitHub token.

### 2.3 Room authorization

`POST /rooms/ticket` (Bearer access JWT) body `{ kind: "repo"|"org", owner, repo? }`.

Server steps:
1. Resolve numeric id: `GET /repos/{owner}/{repo}` or `GET /orgs/{owner}` using the **user's** GitHub token (decrypted). 
   - 404/403 → `403 not_a_member` (deliberately same response for "doesn't exist" to avoid leaking private repo existence).
   - User token can see the repo only if the App is installed there **and** the user has access. If the repo is accessible but the App isn't installed, GitHub returns 404 → ambiguous. To give the right message, additionally call `GET /user/installations` (cached) and, when the owner has no installation, return `403 app_not_installed` with `install_url`. Only returned when the owner login is a user the caller is a member of or a public owner; otherwise `not_a_member`.
2. Permission check:
   - **repo room**: response `permissions.pull === true` for private repos. For public repos require `permissions.push === true` or org membership (D4).
   - **org room**: `GET /user/memberships/orgs/{org}` → `state === "active"`.
3. On success, mint **WS ticket**: JWT TTL **60 s**, single-use (`jti` stored in DO for 2 min), claims `{sub, login, avatar, room_id, perms, auth_at}`.
4. Response `{ticket, wsUrl, room: {id, kind, owner, repo, displayName}}`.

Connection: `GET /ws?ticket=...` (query param acceptable because ticket is 60 s single-use and URLs aren't logged; also supports `Sec-WebSocket-Protocol: bearer.<ticket>`). Worker verifies, forwards to `RoomDO` stub.

Continuous revalidation (revocations must take effect):
- Tickets carry `auth_at`. DO schedules `alarm()` every 10 min; for each connected user whose `auth_at` is > 30 min old it sends `{t:"reauth_required"}` and gives 60 s to reconnect with a fresh ticket (client does this silently by calling `/rooms/ticket`, which re-checks GitHub); otherwise closes with **4401**.
- Hard revoke path: `POST /internal/rooms/:id/revoke {user_id}` (called on GitHub webhooks `member_removed`, `repository` access changes, `installation_repositories` removed; webhook endpoint `/webhooks/github` verifies `X-Hub-Signature-256`). DO closes that user's sockets with **4403** and flags the user as blocked for the room until re-authorized.
- Worst-case exposure after revocation without webhook: 30 min.

Anti-leak rules:
- History/presence only sent after the socket is authenticated.
- No REST endpoint lists rooms or members without a valid ticket-equivalent check.
- Room responses never include which private repos exist.

### 2.4 WebSocket protocol

Framing: JSON text frames, one object per frame, `{ "t": "<type>", ... }`. Protocol version in connect URL `?v=1`; mismatch → HTTP 426. Max frame 16 KB.

**Client → Server**

| `t` | Payload | Notes |
|---|---|---|
| `hello` | `{ v:1, last_seq?: number, client: {name:"herdr-chat", version}, presence?: {branch?: string, status:"active"\|"idle"} }` | First frame within 5 s or closed 4400. |
| `msg.send` | `{ client_id: uuid, body: string, ctx?: Attachment[], reply_to?: seq }` | Idempotent by `client_id`. |
| `msg.edit` | `{ seq, body }` | Own messages only. Window 24 h. |
| `msg.delete` | `{ seq }` | Own messages only (room admins: Phase 2). |
| `typing` | `{ on: boolean }` | Client throttles: send on start, refresh every 4 s, auto-off after 6 s idle. |
| `presence.set` | `{ branch?: string\|null, status: "active"\|"idle" }` | Idle after 5 min of no input/focus; branch only if opted in. |
| `read` | `{ seq }` | Updates `last_read_seq` (debounced 1 s). |
| `history.before` | `{ before_seq, limit<=100 }` | Scroll-back pagination. |
| `ping` | `{}` | Every 25 s. Server replies `pong`. (Use WS auto-response in DO to avoid waking.) |

**Server → Client**

| `t` | Payload |
|---|---|
| `welcome` | `{ room, me:{user_id,login,avatar}, head_seq, last_read_seq, members:[Member], online:[Presence], backlog:[Message] (last 50, or since last_seq up to 500), gap: boolean }` — `gap:true` means client must discard its cache and use backlog. |
| `msg.new` | `{ message: Message }` (also echoes to sender with same `client_id` as ack) |
| `msg.ack` | `{ client_id, seq, ts }` |
| `msg.err` | `{ client_id, code, retry_after_ms? }` |
| `msg.edited` | `{ seq, body, edited_at }` |
| `msg.deleted` | `{ seq }` |
| `typing` | `{ user_id, on }` (never echoed to sender; auto-expires client-side 8 s) |
| `presence.join` / `presence.update` / `presence.leave` | `{ user_id, login, avatar, status, branch?, since }` |
| `history.page` | `{ messages: [...], has_more }` |
| `reauth_required` | `{ deadline_ms }` |
| `error` | `{ code, message }` then close |
| `pong` | `{}` |

Close codes: `4400` bad frame/hello timeout, `4401` auth expired (reauth), `4403` access revoked, `4408` idle/hello timeout, `4409` replaced (same device key reconnecting), `4426` version, `4429` rate abuse, `1001` server restart.

Delivery semantics: at-least-once to clients, exactly-once persisted (dedupe `(room, author, client_id)`), total order by `seq`. Reconnect with `last_seq` → server returns missed messages; if `head_seq - last_seq > 500` → `gap:true`.

Client reconnect backoff: 0.5 s, 1, 2, 4, 8, max 30 s, ±30 % jitter; reset after 60 s stable. Always fetch a new ticket per attempt.

### 2.5 Schemas (Zod in `packages/protocol`, TS shown)

```ts
type Attachment =
  | { kind: "branch";   name: string; sha7?: string }                    // name ≤ 200
  | { kind: "file_line";path: string; line: number; end_line?: number;
      sha7?: string; snippet?: string /* ≤ 2000 chars */ }               // path repo-relative, no ".." / abs
  | { kind: "pr";       number: number; url: string; title?: string };   // url must be https://github.com/{owner}/{repo}/pull/N and match room repo (or org)

type Message = {
  seq: number;              // per-room monotonic
  id: string;               // ULID
  client_id: string;
  author: { user_id: string; login: string; avatar: string };
  body: string;             // ≤ 4000 chars, UTF-8, NFC-normalized, control chars stripped (except \n \t)
  ctx: Attachment[];        // ≤ 3
  mentions: string[];       // user_ids, server-derived from @login against members
  reply_to?: number;
  ts: number;               // server epoch ms
  edited_at?: number;
  deleted?: true;           // body "" when deleted
};

type Member = { user_id; login; avatar; last_seen?: number };
type Presence = { user_id; login; avatar; status: "active"|"idle"; branch?: string; since: number };
```

Server-side validation: all Zod; branch names ≤ 200 and printable; attachment URLs must be same-repo GitHub URLs (prevents phishing cards); body is never interpreted as HTML (client renders as GPUI text); strip zero-width/bidi override chars (U+202A–202E, U+2066–2069).

### 2.6 Persistence

**RoomDO SQLite** (per room):
```sql
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL, client_id TEXT NOT NULL, author_id TEXT NOT NULL,
  author_login TEXT NOT NULL, author_avatar TEXT NOT NULL,
  body TEXT NOT NULL, ctx TEXT NOT NULL DEFAULT '[]', mentions TEXT NOT NULL DEFAULT '[]',
  reply_to INTEGER, ts INTEGER NOT NULL, edited_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0,
  UNIQUE (author_id, client_id)
);
CREATE INDEX messages_ts ON messages(ts);
CREATE TABLE members   (user_id TEXT PRIMARY KEY, login TEXT, avatar TEXT, last_seen INTEGER, last_read_seq INTEGER DEFAULT 0, blocked INTEGER DEFAULT 0);
CREATE TABLE used_tickets (jti TEXT PRIMARY KEY, exp INTEGER);
```
Presence is **in-memory only** (derived from live sockets; `ws.serializeAttachment()` for hibernation). Typing is in-memory only.

Retention: `alarm()` daily prunes `ts < now-30d` and keeps newest 5,000. Deleted messages: body wiped immediately, tombstone row stays until pruned.

**D1** (global): `users(user_id PK, login, avatar, created_at)`, `sessions(sid PK, user_id, refresh_hash, family_id, expires_at, revoked)`, `github_tokens(user_id PK, enc_blob, expires_at)`, `room_registry(room_id PK, kind, owner, repo, canonical_name, resolved_at)`, `installations(owner_id, installation_id)`.

**Client** (`shared()`): `chat.session`, `chat.settings`, `chat.cache.<room_id>` = last 100 messages + `head_seq` (rendered instantly while connecting; purged on 4403 or logout), `chat.outbox` (queued sends). Total cap ~1 MB; evict LRU rooms.

### 2.7 Presence
- Source of truth: live sockets in the DO. `presence.join` on first socket for a user, `presence.leave` after last socket closes + **8 s grace** (prevents flicker on reconnect).
- `status`: `active` (input/window focus in last 5 min) | `idle`.
- `branch` only if user opted in (client omits otherwise; server also drops it unless the member's own `presence.set` carried it — it never infers).
- Offline list = `members` ordered by `last_seen` (limit 100), updated on disconnect.
- Org rooms: presence is per-org; branch is **never** shown in org rooms (different repos).

### 2.8 Rate limits & abuse
Per user per room (token bucket in DO memory, persisted counters not required):

| Resource | Limit |
|---|---|
| `msg.send` | 5 per 5 s sustained, burst 10; 60 per minute |
| `msg.edit` + `delete` | 20 per minute |
| `typing` | 1 per second |
| `presence.set` | 1 per 2 s |
| `history.before` | 10 per 10 s |
| Frame size | 16 KB; body 4,000 chars; ctx ≤ 3; snippet ≤ 2,000 chars |
| Connections | 5 sockets per user per room; 10 rooms per user |
| Identical message repeat | 3 identical bodies in 30 s → `msg.err duplicate` |

HTTP (Worker, via CF Rate Limiting binding keyed by IP+user): `/auth/device/*` 10/min/IP; `/auth/refresh` 30/min/user; `/rooms/ticket` 30/min/user. Violations → `429` with `Retry-After`; WS violations → `msg.err {code:"rate_limited", retry_after_ms}`; 5 violations in 60 s → close `4429`.

Other protections: GitHub API calls cached (ticket checks 60 s per `(user, room)`); webhook signature verification; CORS not needed (native client) but restrict Origin-less requests to known paths; secrets only as Wrangler secrets (`GH_CLIENT_ID`, `GH_APP_ID`, `GH_PRIVATE_KEY`, `GH_WEBHOOK_SECRET`, `JWT_SECRET`, `TOKEN_ENC_KEY`).

### 2.9 Error codes (shared enum)
`unauthorized`, `token_expired`, `not_a_member`, `app_not_installed`, `rate_limited`, `invalid_frame`, `body_too_long`, `duplicate`, `not_author`, `edit_window_closed`, `room_not_found`, `version_unsupported`, `internal`.

### 2.10 Observability & privacy
- Server logs: no message bodies, no tokens; log `room_id` hash, user_id, event type, latency.
- Privacy page text in README: what is stored (messages 30 d, GitHub login/avatar, encrypted GitHub token), what is not (code, cwd, absolute paths).
- User data deletion: `DELETE /me` removes sessions, tokens, user row; messages authored are anonymized to "ghost".
- Messages are **not** end-to-end encrypted; the operator can read them. State this in the README.

---

## 3. Mod implementation design

### 3.1 File layout

```
herdr-chat-mod/
├─ DESIGN.md
├─ README.md
├─ package.json                  # workspaces: mod, server, packages/*
├─ tsconfig.base.json
├─ packages/
│  └─ protocol/
│     ├─ src/schema.ts           # Zod: Message, Attachment, frames, error codes
│     ├─ src/constants.ts        # limits (4000, 16KB, retention…)
│     └─ src/index.ts
├─ mod/                          # runs inside Herdr (ES2022, no DOM)
│  ├─ herdr.mod.json             # manifest [ASSUMPTION: exact name/shape — check Phase 0]
│  ├─ src/
│  │  ├─ main.ts                 # entry: register command, hotkeys, start controller
│  │  ├─ controller.ts           # app state machine (see 3.2)
│  │  ├─ store.ts                # tiny observable store; selectors; notifies views
│  │  ├─ git/
│  │  │  ├─ remote.ts            # exec git, parseRemote()
│  │  │  └─ context.ts           # branch/file:line/PR collectors
│  │  ├─ net/
│  │  │  ├─ api.ts               # fetch wrapper, refresh-on-401
│  │  │  ├─ auth.ts              # device flow driver
│  │  │  ├─ socket.ts            # websocket, backoff, queue, heartbeats
│  │  │  └─ roomManager.ts       # LRU of ≤3 live room sockets
│  │  ├─ notify/notifier.ts      # mention/all rules, coalescing, DND, sound
│  │  ├─ persist/storage.ts      # shared() wrappers, versioned migrations
│  │  ├─ render/markdown.ts      # mini-markdown → element tree
│  │  ├─ ui/
│  │  │  ├─ theme.ts             # token map from herdr.theme(), spacing consts
│  │  │  ├─ ChatWindow.ts        # root view (header, body, composer)
│  │  │  ├─ Header.ts
│  │  │  ├─ Timeline.ts          # v_virtual_list, scroll anchoring, unread divider
│  │  │  ├─ MessageRow.ts
│  │  │  ├─ AttachmentCard.ts
│  │  │  ├─ Composer.ts          # Input, mention popover, slash menu, chips
│  │  │  ├─ PeoplePanel.ts
│  │  │  ├─ SettingsPopover.ts
│  │  │  └─ states/              # one file per state screen in §1.9
│  │  └─ util/{debounce,ulid,time,secrets-scan}.ts
│  └─ test/                      # vitest: remote.parse, markdown, socket backoff, notifier
├─ server/
│  ├─ wrangler.toml              # DO binding ROOM, D1 binding DB, rate-limit bindings
│  ├─ migrations/0001_init.sql
│  ├─ src/
│  │  ├─ index.ts                # Hono app: routes, ws upgrade
│  │  ├─ routes/{auth,rooms,webhooks,me}.ts
│  │  ├─ github.ts               # device flow, repo/org checks, installation tokens, cache
│  │  ├─ crypto.ts               # JWT, AES-GCM, hashing
│  │  ├─ room/RoomDO.ts          # hibernating WS DO
│  │  ├─ room/engine.ts          # pure logic: validate, rate limit, seq (unit-testable)
│  │  └─ room/schema.sql.ts
│  └─ test/                      # vitest + miniflare
└─ scripts/dev-two-clients.ts    # headless clients to test presence/reconnect
```

### 3.2 Client state machine
`controller.ts` — single source of truth, states from §1.9:

```
BOOT → (no session) SIGNED_OUT → AUTH_DEVICE → READY_NO_ROOM
BOOT → (session) READY_NO_ROOM
READY_NO_ROOM --focused space change--> RESOLVING_REMOTE
RESOLVING_REMOTE → {NO_SPACE|NOT_A_REPO|NO_REMOTE|UNSUPPORTED_HOST|CHECKING_ACCESS}
CHECKING_ACCESS → {NO_ACCESS|APP_NOT_INSTALLED|CONNECTING}
CONNECTING → LOADING_HISTORY → LIVE ⇄ RECONNECTING → (4403) NO_ACCESS | (4401) REAUTH → CONNECTING
```
Store shape: `{ session, rooms: Map<RoomId, RoomState>, activeRoomId, ui: {sidebarOpen, composerDraft per room, popovers}, net: {status} }`. Views subscribe to slices; GPUI re-render is triggered on store notify (coalesced per frame).

Composer drafts persist per room across room switches and restarts.

### 3.3 Timeline rules
- Virtual list rows are variable height: measure on first render, cache by `(seq, width)`; invalidate on width change or edit.
- Stick to bottom if within 80 px of bottom when new message arrives; else show jump pill with count.
- On opening the window: scroll to `last_read_seq + 1` ("New messages" divider), else bottom.
- Prepend history pages with scroll anchoring (keep the first visible message stable).
- Mark read when window focused and message is in viewport ≥ 500 ms.

### 3.4 Notifier rules (pure function, unit-tested)
`shouldNotify(msg, roomMode, windowFocused, atBottom, dnd, me) → "none" | "toast" | "toast+sound"` per §1.8.

---

## 4. Implementation recipe (ordered; each step shippable and testable)

**Phase 0 — Spike (½ day). Verify all [ASSUMPTION]s** with a throwaway mod:
1. Manifest format and how a mod registers a command/hotkey/overlay window.
2. `websocket` module API (events, binary, close codes, custom headers/subprotocols).
3. `exec` argument form and cwd handling; `panes()` branch field.
4. `v_virtual_list` variable heights, `Input` multiline + key interception (Enter vs Shift+Enter), `Popover` anchoring.
5. `shared()` size limits and isolation between mods; `notify` click handler; status-bar item API; hotkey API; alpha color helper.
Write findings to `docs/spike.md`; update this file's assumptions.

**Phase 1 — Server core (1–2 days)**
1. Scaffold `server` with Wrangler, Hono, D1 migration, `packages/protocol`.
2. Implement `github.ts` device flow + `/auth/*` + JWT + encrypted token storage. Tests with mocked GitHub.
3. `/rooms/ticket` with repo/org checks + cache. Tests: private no access, public no push, org inactive, app not installed.
4. `RoomDO`: hello/welcome, send/ack/new, history, edit/delete, typing, presence (grace), rate limits, alarm for reauth + pruning. Unit test `engine.ts` heavily.
5. Webhook revocation endpoint + signature test.
6. `scripts/dev-two-clients.ts` to prove ordering, dedupe, reconnect with `last_seq`, 4403 behavior.

**Phase 2 — Mod skeleton (1 day)**
`remote.ts` + tests → `store/controller` → `auth.ts` (device flow UI with clipboard + open_url) → `api.ts` refresh logic → static `ChatWindow` with all state screens driven by a debug state picker.

**Phase 3 — Realtime chat (2 days)**
`socket.ts` (backoff, queue, heartbeat) → `Timeline`/`MessageRow`/`markdown` → `Composer` (send, multiline, drafts) → presence panel → typing line → unread + read cursor → edit/delete → reconnect UX banners.

**Phase 4 — Dev-native features (1–2 days)**
Mentions picker + chips → slash commands & attachments (`/branch`, `/here`, `/pr`) → AttachmentCard + open on GitHub → secret-scan warning → notifier (`notify`, sound, DND, coalescing) → org room tab → room LRU manager → settings popover (branch-presence toggle).

**Phase 5 — Hardening & release**
Persistence caches/outbox + migrations, perf pass (1,000-message room scroll, 200 online), accessibility/keyboard pass, light/dark theme screenshots, README (install the GitHub App, self-host, privacy), `wrangler deploy` script and GitHub Actions CI (typecheck, vitest, miniflare tests).

### Acceptance criteria (v1 done when)
1. Switching Herdr spaces switches rooms in < 300 ms (cached) / < 1.5 s (cold), including worktrees and SSH/HTTPS remotes.
2. A user without access to a private repo gets `NO_ACCESS` and can never receive any message, presence, or member list for it (verified by test with a second account).
3. Removing a user from the org/repo kicks them within 30 min without webhook, within 5 s with webhook.
4. Two clients see ordered messages, typing, and presence updates; killing the network and restoring it delivers missed messages without duplicates.
5. @mention produces exactly one toast (coalescing) and clears on read.
6. Window renders correctly in both light and dark Herdr themes using only theme tokens.
7. No GitHub token, cwd, or absolute path appears in any client-to-server frame or server log.
8. Idle room costs no DO duration (hibernation verified in dashboard).

---

## 5. Open questions (answer to refine; defaults above apply otherwise)
1. **GitHub App vs OAuth App.** App is least-privilege but requires org admins to install it for private repos. If you want zero-install for private repos, we'd use an OAuth App with `repo` scope (much broader — not recommended).
2. **Who operates the backend** — you (one hosted instance) or self-host per team? Affects `serverUrl` defaults and the privacy language.
3. **Public repos**: keep "write access required" (D4), or open to any signed-in GitHub user?
4. **History**: is 30 days / 5k messages right, or should it be shorter (privacy) or unlimited?
5. **Org room**: v1 or defer? It adds one tab and one authz path.
6. **DMs and threads**: confirm they are Phase 2+.
7. **Branch presence**: confirm off-by-default opt-in.
