<p align="center"><img src="assets/icon-256.png" alt="Emanci Chat" width="112"></p>

<h1 align="center">Emanci Chat for Herdr</h1>

Real-time chat for the people working on the same GitHub repository, inside the Herdr App. The room is found automatically from the
Git remote of the space you're in, and access follows your real GitHub permissions, so private repos stay private.

![Emanci Chat](preview.png)

<p align="center"><img src="assets/demo.gif" alt="Animated illustration: two people chat, a pull request card appears, CI fails then passes (sample data)" width="640"><br><sub>Illustration with sample data, not a real room.</sub></p>

## What you get
- **A room per repo**, picked from the focused space's Git remote. *Following* switches rooms as you move between spaces; *Pinned* keeps one.
- **Presence**: Online, Away, Busy (mutes notifications) or Offline, with GitHub avatars, profile cards and your teammates' last-seen times.
- **@mentions** with autocomplete and notifications; replies, emoji reactions, edit and delete.
- **Code context**: `/branch`, `/pr`, `/file src/app.js:12-30`, `/term 40` (last lines of your focused terminal) and `/code` (clipboard as a code block), with PR and issue cards. Terminal output is shown for review before it is sent, with a warning if it looks like it holds a credential.
- **Screenshots** from the clipboard or a file (macOS).
- **GitHub activity** in the room: PRs opened and merged, review requests, approvals, CI failing and recovering. You're mentioned only when it concerns you.
- **Window or dock**: a floating window, or a panel in your layout (**Dock** / **Undock**) that keeps running in the background so notifications still arrive.

## Install
Ask Herdr to add the mod from its marketplace page, or copy `mods/team-chat/` into `~/.config/herdr-app/mods/`, then run
`herdr-app check ~/.config/herdr-app/mods/team-chat`.

## Set up the server (once per team)
Emanci Chat needs a small server. **Nobody hosts one for you**: you deploy your own on Cloudflare (free plan is enough for a small team),
which means your team's messages live in your account. Follow **[SELF-HOSTING.md](SELF-HOSTING.md)** (about 20 minutes), then on each machine create
`~/.config/herdr-app/mods/team-chat/config.json`:

```json
{ "serverUrl": "https://herdr-chat.<your-subdomain>.workers.dev", "notifyMode": "mentions" }
```

| Option | Values | Default |
|---|---|---|
| `serverUrl` | your server's address | none (the mod shows setup instructions) |
| `notifyMode` | `mentions`, `all`, `mute` | `mentions` |
| `sharePresenceBranch` | `true` shows your Git branch next to your name | `false` |

Open it from the command palette (**Emanci Chat**), or add a key such as `"cmd-shift-m": "mod.open:team-chat"` to `global` in `~/.config/herdr-app/keys.json`.

## What this mod accesses
- **Network**: your chat server (HTTPS/WebSocket) and `avatars.githubusercontent.com` for avatars. Nothing else.
- **Programs it runs**: `git` (find the remote, branch, tracked files), `gh` (look up PR/issue cards; uses your existing `gh` login, and is optional),
  `curl` (avatar and image transfer), `sips` and `osascript` (screenshot handling, macOS), `find` (clean its own cache), `open` (view an image), `hc read` (the `/term` command).
- **Files**: its own folder (`avatars/`, `images/`), `data/team-chat/shared.json` (your sign-in and settings), and, for Dock, `layouts/main-chat.json`.
  `/file` reads only files tracked by Git in the repo you're in, and only when you ask. Your sign-in tokens never leave your machine except to your own server.
- **Your layout**: **Dock** makes a copy of the `main` layout named `main-chat`. It never edits `main`.

## Security notes
- Messages are **not end-to-end encrypted**: whoever runs the server can read its rooms. Pick a host you trust, or run your own.
- Sign-in is GitHub's device flow. Only enter a code that your own Herdr window just showed you, and check that the page names this app.
- `/term` and `/code` show the text for review first and warn about common credential patterns. The check can miss things, so read before you send.
- Install a tagged release rather than `main`, and read the diff before you update. Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Limits
- Without Dock, the chat only runs while its window is open, so a closed window gets no notifications.
- Rooms are repository rooms; there is no org-wide or direct-message room yet.
- Screenshot and clipboard-image features need macOS. Everything else is cross-platform in principle, but has only been tried on macOS.
- Listing collaborators needs push access on GitHub; people without it still chat but may not be listed while offline.

## Repository layout
- `mods/team-chat/` the Herdr mod (plain JavaScript)
- `server/` the Cloudflare Worker (TypeScript) · `SELF-HOSTING.md` how to deploy it
- `RECIPE.md` a brief to rebuild the mod from scratch · `docs/` design notes and developer guide
- `test/`, `scripts/` tests and checks

License: MIT. See [CHANGELOG.md](CHANGELOG.md).
