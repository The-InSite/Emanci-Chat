# Changelog

## Unreleased
- Security: the local sign-in file is now owner-only (mode 600).
- Security: dev login (`DEV_AUTH`) also requires a request from localhost.
- Security: downloads of images and avatars are https-only (local dev server excepted), with redirects capped and kept on https.
- Security: sign-in and refresh endpoints share a rate limit across all Worker instances (new migration `0002_rate_limits.sql`: run `wrangler d1 migrations apply` when updating).
- Added `SECURITY.md` and security notes in the README.
- Security: someone removed from a repo can no longer get back in during the 60-second access cache: new socket tickets always re-check GitHub.
- Security: `/file` refuses symlinks and submodules (they could point outside the repo), and matches the path literally.
- Security: chat links are only clickable for `https`, `http` and `mailto`; anything else (`javascript:`, `file:`, relative paths…) is shown as text.
- Tests: the whole GitHub authorization path (repo/org × owner/writer/reader/outsider/removed, no-leak parity, cache behaviour) is now covered with a fake GitHub.

## 1.0.0
- Repo-scoped rooms found from the focused space's Git remote; Follow / Pin, room switcher, recent rooms.
- Sign in with GitHub (device flow); access follows repository permissions and is re-checked continuously.
- Presence with Online / Away / Busy / Offline, GitHub teammates roster with avatars and profile cards.
- @mention autocomplete and mention notifications; replies, emoji reactions, edit and delete.
- Code context: `/branch`, `/pr`, `/file path:12-30`, `/term [n]`, `/code`; PR and issue cards.
- Image attachments from the clipboard or files.
- GitHub activity feed (PR opened/merged, review requests, approvals, CI failures and recoveries).
- Floating window or docked panel (`Dock` / `Undock`), shared sign-in between them.
