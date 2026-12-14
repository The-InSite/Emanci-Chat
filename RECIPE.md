# Emanci Chat

A real-time chat for the people working on the same GitHub repository, inside the Herdr App. It opens as a floating window (780×560)
or as a docked panel, finds its room from the Git remote of the space you're in, signs you in with GitHub, and shows who's online,
the conversation, and a message box with code-sharing commands. It needs a small server (Cloudflare Worker) described at the end.

![Emanci Chat](preview.png)

## What you see
Top to bottom, in the theme's own colors (`theme()`; never hard-coded):
1. **Header bar** (`chrome` background, bottom border, 12 px side padding, items 24 px tall): a status dot (green connected, amber
   connecting/reconnecting, grey offline); the room name `owner/repo` (semibold 13 px) with a small ▾ when other recent rooms exist,
   which opens the **room switcher**; flexible space; `N online`; your **status chip** (dot + Online/Away/Busy/Offline), which opens a
   picker with a one-line hint per option; **Following / Pinned**; **Dock** (floating) or **Undock** (docked); ✕ (floating only).
2. **Optional strips** under the header: a note ("Showing X · this folder isn't a repo with a GitHub remote"), a connection banner.
3. **Timeline** (flex, scrolls): day separators ("Today", "Yesterday", dates); messages with a 28 px GitHub avatar, login (semibold), time
   (muted 11 px), body as markdown (no raw HTML); consecutive messages by one person within 5 minutes group without repeating the header.
   Messages from *GitHub* are compact one-line rows with a ◆ marker (✗ red / ✓ green for CI) and a PR/branch card beneath. A "New messages"
   divider marks where unread messages start.
4. **People sidebar** (200 px, only when the pane is at least 640 px wide): ONLINE — n then OFFLINE — n, each with avatar, name, and
   branch or "last seen"; away/busy shown as small labels. A "GitHub activity: All / Only about me / Hidden" toggle sits at the bottom.
5. **Composer** (bottom): a multi-line textarea (1–6 rows) with placeholder "Message…", an "Attach image" link, strips above it for a reply,
   an edit, staged images, or a reviewed code block, and an `@` mention list that pops up above it.
Empty/err states are centered cards: sign in with GitHub (device code shown large with a Copy button), "Emanci Chat is docked", "needs a chat
server" (shown when no `serverUrl` is configured), no access, install the GitHub App, outdated version.

## How it behaves
- **Rooms**: the focused terminal's folder (else the space's folder) → `git remote get-url origin` (any remote if no origin) → `owner/repo`
  on github.com only. *Following* re-detects when focus moves; if the new place has no repo it stays in the current room. *Pinned*
  keeps a room until unpinned. The last room is remembered; the switcher lists recent rooms. Pinned state survives restarts and Dock/Undock.
- **Sign-in**: GitHub device flow (show the code, open github.com/login/device, poll). Tokens are stored by the mod; access tokens refresh
  automatically. Refresh tokens are single-use, so before refreshing, re-read shared storage and use a newer token another copy already wrote.
- **Sending**: Enter sends, Shift+Enter newline. Messages show as pending, then confirmed (ack), or failed with Retry; the client id makes
  re-sends idempotent. Up-arrow in an empty box edits your last message (24 h window); hover actions: React (8 fixed emoji: 👍 👎 ❤️ 🎉 😄 👀 ✅ 🚀), Reply
  (quotes the parent, mentions its author), Edit and Delete (own messages, confirm on delete).
- **Mentions**: `@` + letters lists room people, ranked by prefix; ↑/↓ + Tab/Enter or click accepts; Esc closes. A message mentioning you
  notifies you; replies notify the parent's author.
- **Presence**: others see you online while the window/dock is open; Away and Busy override active/idle; Offline hides you entirely
  (no join/leave, typing, or last-seen). Busy mutes notifications. "X is typing…" appears under the timeline.
- **Notifications**: a toast (and sound for mentions) when the window isn't focused or you're scrolled up; `notifyMode` = mentions | all | mute.
  The window title/badge shows the unread count. GitHub activity notifies only when it mentions you.
- **Code context**: `/branch` shares branch + short SHA; `/pr` the open PR for the branch (`gh pr view`); `/file path:12-30` a tracked file's
  lines (only files in `git ls-files`, ≤ 2000 chars) as a collapsed code card; `/term [n]` the last n (default 25, max 200) lines of the focused
  terminal (`hc read`) and `/code` the clipboard text; both are placed in the composer as a fenced block, with a credential warning, and are
  only sent when you press Enter. Pasting a PR/issue URL or `#123` shows a card (looked up locally with `gh`). Fenced code in any message renders as a
  block with a language/line-count header, Copy, and Expand/Collapse past 14 lines.
- **Images**: paste (Cmd+V) or "Attach image"; normalized to PNG (JPEG fallback), ≤ 1600 px and ≤ 1.45 MB, up to 3 per message; uploaded through a
  short-lived signed URL; shown inline once downloaded to the mod's own `images/` folder (Herdr only draws images under its home folder).
- **Profiles**: click a name or avatar for a side card (name, bio, company, location, public blog, GitHub link). Avatars are cached to disk.
- **Dock**: copies the `main` layout to `main-chat`, adds a 400 px column inside the `sheet` row (`id: team-chat-dock`, `mod: team-chat`), checks
  the file was accepted, switches to it, then closes the window. Undock switches back to `main`. A floating window opened while docked just says so.
- **Commands**: `/demo` replays sample GitHub events locally; `/center` moves the window to a safe spot.

## Built from
- **Files** in `mods/team-chat/`: `main.js` (the view), `chat-state.js` (pure reducer), `connection.js` (WebSocket with ticket, resume, backoff),
  `api.js` (HTTP + sessions), `store.js` (file-backed shared storage), `remote.js` (remote parsing), `refs.js` (commands, cards, fences, secrets scan),
  `images.js`, `avatars.js`, `mention.js`, `markdown.js`, `dock.js`, `config.js`, `protocol.js`, and `mod.json`:
  `{"place":"none","title":"Emanci Chat","focusable":true,"overlay":{"kind":"window","key":"team-chat","keep":true,"width":780,"height":560},
  "palette":[{"title":"Emanci Chat","command":"mod.open","args":{"name":"team-chat"}}]}`.
- **Herdr functions**: `theme`, `focused`, `spaces`, `exec`, `hc`, `readTextFile`, `writeTextFile`, `appHome`, `settings`, `notify`, `playSound`, `setBadge`,
  `pickFiles`, `openOverlay`/`closeOverlay`, `run` (`layout.clone`, `layout.set`, `layout.switch`), `layouts`, `props`, `checking`, `window`; GPUI builders
  (`div`, `h_flex`, `v_flex`, `TextView.markdown`, `TextareaState` with its `change`/`submit`/`focus`/`blur`/`paste_other` events, `ScrollHandle`, `image`).
  A mod's `localStorage` differs per props, so state shared between window and dock lives in `data/team-chat/shared.json`.
- **Server contract** (Cloudflare Worker, Hono + a Durable Object per room with SQLite, D1 for users/sessions): `POST /auth/device/start|poll`,
  `/auth/refresh`, `/auth/logout`; `POST /rooms/ticket` (returns a 60 s single-use WebSocket ticket after re-checking GitHub access), `/rooms/roster`,
  `/rooms/profile`, `/rooms/image-upload`, `/rooms/image-url`; `GET /ws`; `POST /webhooks/github` (signature-checked: revokes removed members,
  turns PR/review/check events into system messages). WebSocket frames (JSON, ≤ 16 KB, protocol version 1): client → `hello`, `msg.send`, `msg.edit`,
  `msg.delete`, `react`, `typing`, `presence.set`, `read`, `history`; server → `welcome` (backlog, roster, head), `msg.new`, `msg.ack`, `msg.err`,
  `msg.edited`, `msg.deleted`, `reaction`, `presence.join|update|leave`, `typing`, `history.page`, `closing`. Limits: body 4000 chars, 3 attachments,
  30-day / 5000-message retention, per-user rate limits. Authorization is by GitHub repo permission, never by room name alone.
  See `SELF-HOSTING.md` for the GitHub App it needs.
- **Programs run**: `git`, `gh` (optional), `curl`, `sips`, `osascript` (macOS image handling), `find`, `open`.
