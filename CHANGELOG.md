# Changelog

## Unreleased
- Moderation: people GitHub lists as maintainers or admins of a repo (or admins of an org) can delete other people's messages. The removal is shown as "removed by moderator <name>" and recorded in a moderation log (90 days). Needs a server deploy and a mod reload; no migration (the log table is created on first use).
- Moderation: moderators can also mute a person for 1 hour or 24 hours (the server also accepts 10 minutes, 7 days or until unmuted) and remove them from the room, from the person's profile. A muted person can read but not post, react, edit or upload; a removed person is disconnected and gets no new connection until restored. Moderators can't be muted or removed. Needs a server deploy and a mod reload; no migration.
- Reports: anyone can report someone else's message (spam, abusive, private info, other; once per message, rate limited). Moderators see open reports grouped by message in a new Moderation pane (sidebar) with Delete message, Mute 1 hour and Dismiss, plus a log of what moderators did. Reports and log entries are kept 30 and 90 days. Needs a server deploy and a mod reload; no migration.
- Tests: `scripts/abuse.mjs` now checks moderation and reports (42 checks) and exits by itself when done.

## 1.1.0 - 2026-12-14
Server: deploy with `wrangler deploy`; run `wrangler d1 migrations apply` if you haven't applied `0002_rate_limits.sql`. Mod: restart Herdr or switch layouts once.
- Security: the local sign-in file is now owner-only (mode 600).
- Security: dev login (`DEV_AUTH`) also requires a request from localhost.
- Security: downloads of images and avatars are https-only (local dev server excepted), with redirects capped and kept on https.
- Security: sign-in and refresh endpoints share a rate limit across all Worker instances (new migration `0002_rate_limits.sql`: run `wrangler d1 migrations apply` when updating).
- Added `SECURITY.md` and security notes in the README.
- Security: someone removed from a repo can no longer get back in during the 60-second access cache: new socket tickets always re-check GitHub.
- Security: `/file` refuses symlinks and submodules (they could point outside the repo), and matches the path literally.
- Security: chat links are only clickable for `https`, `http` and `mailto`; anything else (`javascript:`, `file:`, relative paths…) is shown as text.
- Security: sign-in opens only `https://github.com/login/device` and other links only open on github.com, so a hostile server can't send you to a look-alike page; the sign-in screen now says to check the app name.
- Security: images are refused above 16 megapixels or 8000 px on a side (decompression bombs); deleting a message deletes its pictures; a `read` flood is rate limited.
- Security: the image id the server returns after an upload must be 32 hex characters before it becomes a file name; upload URLs must be https; values passed to `gh` are strictly checked.
- Security: webhook payloads over 2 MB or not a JSON object are refused; handlers never throw on odd events.
- Security: key rotation without signing everyone out (`JWT_SECRET_PREV`, `TOKEN_ENC_KEY_PREV`, see SELF-HOSTING.md).
- Renamed the product label to **Emanci Chat** (the mod key stays `team-chat`, so key bindings and sign-in carry over). New icon, favicon, avatar icon, magpie mascot and social preview in `assets/`.
- Docs: `docs/THREAT-MODEL.md`, `docs/RELEASING.md`, `docs/ROADMAP.md`, Dependabot.
- Tests: abuse and load scripts (`scripts/abuse.mjs`, `scripts/load.mjs`); the whole GitHub authorization path (repo/org × owner/writer/reader/outsider/removed, no-leak parity, cache behaviour) is now covered with a fake GitHub.

## 1.0.0
- Repo-scoped rooms found from the focused space's Git remote; Follow / Pin, room switcher, recent rooms.
- Sign in with GitHub (device flow); access follows repository permissions and is re-checked continuously.
- Presence with Online / Away / Busy / Offline, GitHub teammates roster with avatars and profile cards.
- @mention autocomplete and mention notifications; replies, emoji reactions, edit and delete.
- Code context: `/branch`, `/pr`, `/file path:12-30`, `/term [n]`, `/code`; PR and issue cards.
- Image attachments from the clipboard or files.
- GitHub activity feed (PR opened/merged, review requests, approvals, CI failures and recoveries).
- Floating window or docked panel (`Dock` / `Undock`), shared sign-in between them.
