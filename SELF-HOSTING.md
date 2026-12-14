# Self-hosting the Team Chat server

The Team Chat mod talks to a small server that you run yourself on Cloudflare (Workers + Durable Objects + D1).
It fits the free plan for a small team. You, as the host, can read every message in your server's rooms, so host it for a team you
trust and tell them.

Plan on about 20 minutes. You need a Cloudflare account, a GitHub account that owns (or can create) a GitHub App, and Node 20+.

## 1. Get the code and create the database

```sh
git clone https://github.com/The-InSite/Emanci-Chat && cd Emanci-Chat/server
npm install
cp wrangler.example.toml wrangler.toml          # wrangler.toml is git-ignored: it holds your own ids
npx wrangler login
npx wrangler d1 create herdr-chat               # prints a database_id: paste it into wrangler.toml
npx wrangler d1 migrations apply herdr-chat --remote
```

## 2. Deploy once to learn your URL

```sh
npx wrangler deploy                             # prints https://herdr-chat.<your-subdomain>.workers.dev
curl https://herdr-chat.<your-subdomain>.workers.dev/health      # → {"ok":true,"v":1}
```

(Sign-in won't work yet: the GitHub App and secrets come next.)

## 3. Create the GitHub App

GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**.

| Field | Value |
|---|---|
| Name | anything unique, e.g. `acme-team-chat` (its slug goes in the install URL) |
| Homepage URL | any page, e.g. this repository |
| Callback URL | leave empty (not used) |
| **Enable Device Flow** | ✅ on (this is how the mod signs people in) |
| Expire user authorization tokens | ✅ on (the default) |
| Webhook → Active | ✅ on |
| Webhook URL | `https://herdr-chat.<your-subdomain>.workers.dev/webhooks/github` |
| Webhook secret | a random string; keep it for step 4 (`openssl rand -hex 32`) |
| Repository permissions | **Metadata**: read-only (always on) · **Pull requests**: read-only · **Checks**: read-only |
| Organization permissions | **Members**: read-only |
| Subscribe to events | **Member**, **Organization**, **Pull request**, **Pull request review**, **Check suite** |
| Where can it be installed | "Only on this account" for one team; "Any account" if several orgs share the server |

After creating it: note the **Client ID** and the app's slug, and **generate a client secret**.

What each permission is for: *Metadata* lets the server check that someone really has access to the repo; *Members* lists org
teammates; *Pull requests* and *Checks* power the GitHub activity feed; the webhook events also revoke a person's chat access
when they are removed from a repo or org.

## 4. Configure and deploy

Edit `wrangler.toml`: set `GH_CLIENT_ID` and `GH_APP_INSTALL_URL` (`https://github.com/apps/<slug>/installations/new`).

Set the secrets (each command asks you to paste the value; never put them in a file or in chat):

```sh
npx wrangler secret put GH_CLIENT_SECRET        # from the GitHub App page
npx wrangler secret put GH_WEBHOOK_SECRET       # the webhook secret from step 3
npx wrangler secret put JWT_SECRET              # any long random string: openssl rand -base64 48
npx wrangler secret put TOKEN_ENC_KEY           # another one; encrypts GitHub tokens at rest
npx wrangler deploy
node ../scripts/prod-smoke.mjs https://herdr-chat.<your-subdomain>.workers.dev     # should end with 8/8 ok
```

Never set `DEV_AUTH` on a deployed Worker: it lets anyone sign in as anyone.

## 5. Install the app and point the mod at your server

- Install the GitHub App on the account or org that owns your repos (the install URL from step 4). Repos can be "all" or selected.
  People who haven't installed it see a "Install the GitHub App" button inside the chat.
- On every machine that uses the mod, create `~/.config/herdr-app/mods/team-chat/config.json`:

```json
{ "serverUrl": "https://herdr-chat.<your-subdomain>.workers.dev" }
```

Open Team Chat (command palette → "Team Chat"), sign in with GitHub, and you're in the room for the repo you're working in.

## Who can join a room

Rooms are named after a GitHub repository. Access follows GitHub and is re-checked on every connection: private repos need read
access; public repos need push access (or org membership). Set `PUBLIC_REPO_MIN_PERMISSION = "pull"` under `[vars]` to let anyone
who can read a public repo join. Removing someone from the repo or org disconnects them (via the webhook).

## What the server keeps

Messages and images for 30 days (messages capped at 5,000 per room, images at 200 MB per room); presence is held in memory;
GitHub tokens are encrypted with `TOKEN_ENC_KEY`. Deleting a message removes it. "Sign out everywhere" and account deletion are in the API
(`/auth/logout`, `DELETE /me`).

## Updating and troubleshooting

- Update: `git pull`, `cd server && npm install && npx wrangler d1 migrations apply herdr-chat --remote && npx wrangler deploy`.
- Logs: `npx wrangler tail`.
- Sign-in says "not configured": `GH_CLIENT_ID` / `GH_CLIENT_SECRET` are missing, or Device Flow is off on the app.
- Sign-in works but a room says "no access": the GitHub App isn't installed on that repo's owner, or the person lacks access on GitHub.
- No GitHub activity in the room: the app needs the Pull requests and Checks permissions accepted by each installation's owner,
  and the webhook URL/secret must match (GitHub → your app → Advanced → Recent deliveries shows each attempt).
