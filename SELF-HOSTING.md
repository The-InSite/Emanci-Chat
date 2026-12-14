# Self-hosting Emanci Chat

Emanci Chat has two parts: the **mod** that runs inside the Herdr App, and a small **server** that carries the messages. Nobody hosts the
server for you by default. This guide takes you from nothing to a working team chat in about 30 minutes, with a check after every step so
you know it worked before moving on.

## What you're deploying

```
 Herdr App (each teammate)                 Your Cloudflare account                      GitHub
 ┌───────────────────────┐   HTTPS / WS    ┌──────────────────────────────┐   API   ┌──────────────┐
 │ Emanci Chat mod       │ ──────────────▶ │ Worker  herdr-chat           │ ──────▶ │ your GitHub  │
 │ (signs in, shows chat)│                 │  ├ D1 database: users, sessions│        │ App: who may │
 └───────────────────────┘                 │  └ Durable Object per repo:   │ ◀────── │ join a room, │
                                           │     messages, images, presence│ webhooks│ PR/CI events │
                                           └──────────────────────────────┘         └──────────────┘
```

- **Cloudflare Worker + D1 + Durable Objects**: the server. One room (one Durable Object) per GitHub repository.
- **A GitHub App that you own**: how people sign in and how the server checks they may enter a room. It also feeds the PR/CI activity.
- **Your data**: everything lives in your Cloudflare account, and you, as the host, can read the rooms on your server. Tell your team.

## Cost
Cloudflare's **free plan** includes Durable Objects (SQLite-backed) with a daily allowance, which is enough to try this and for a small
team. If you outgrow it, the Workers **Paid plan** has a monthly minimum and then pay-as-you-go rates. WebSocket traffic counts as
Durable Object requests. Rates change, so read the [Durable Objects pricing page](https://developers.cloudflare.com/durable-objects/platform/pricing)
before you rely on a number, and set a billing alert in the Cloudflare dashboard if you go on the paid plan. GitHub and Herdr are free for this.

## Before you start
| You need | Check |
|---|---|
| A Cloudflare account | free is fine: https://dash.cloudflare.com/sign-up |
| A GitHub account that can create a GitHub App (your user, or an org you own) | Settings → Developer settings |
| Node.js 20 or newer | `node --version` |
| `git` and `openssl` | `git --version && openssl version` |
| The Herdr App with the mod installed | `herdr-app check ~/.config/herdr-app/mods/team-chat` prints "check passed" |

Keep a scratch note open. You will collect: your **Worker URL**, the GitHub App's **Client ID**, **slug**, **client secret** and the **webhook secret**.

## Step 1. Get the code and create the database
```sh
git clone https://github.com/The-InSite/Emanci-Chat && cd Emanci-Chat/server
npm install
cp wrangler.example.toml wrangler.toml        # git-ignored: holds your own ids
npx wrangler login                            # opens a browser to authorize wrangler
npx wrangler d1 create herdr-chat
```
`d1 create` prints a `database_id`. Open `wrangler.toml` and paste it over `REPLACE-WITH-THE-ID-…`. Then create the tables:
```sh
npx wrangler d1 migrations apply herdr-chat --remote
```
✅ You should see the migration `0001_init.sql` applied. ❌ "Couldn't find a D1 DB": the `database_id` in `wrangler.toml` is wrong.

## Step 2. Deploy once to get your URL
```sh
npx wrangler deploy
```
It prints `https://herdr-chat.<your-subdomain>.workers.dev`. Write it down, then:
```sh
curl https://herdr-chat.<your-subdomain>.workers.dev/health        # → {"ok":true,"v":1}
```
✅ That JSON means the server is running. Sign-in doesn't work yet; the GitHub App comes next.
(To use your own domain instead, add a `routes` entry to `wrangler.toml`; see Cloudflare's custom-domain docs. Use that address everywhere below.)

## Step 3. Create the GitHub App
GitHub → your avatar → **Settings → Developer settings → GitHub Apps → New GitHub App** (for an org: the org's Settings → Developer settings).

| Field | Value | Why |
|---|---|---|
| Name | unique, e.g. `acme-team-chat` | its slug goes in the install link |
| Homepage URL | any page, e.g. your repo | required by GitHub, unused |
| Callback URL | leave empty | the mod signs in with a device code, not a redirect |
| **Enable Device Flow** | ✅ | this is the sign-in method |
| Expire user authorization tokens | ✅ (default) | keeps tokens short-lived |
| Webhook → Active | ✅ | |
| Webhook URL | `https://herdr-chat.<your-subdomain>.workers.dev/webhooks/github` | removes people from chat when they lose repo access; feeds PR/CI activity |
| Webhook secret | output of `openssl rand -hex 32` (save it) | the server rejects unsigned webhooks |
| Repository permissions | **Metadata** read-only · **Pull requests** read-only · **Checks** read-only | verify access; GitHub activity feed |
| Organization permissions | **Members** read-only | list org teammates |
| Subscribe to events | **Member**, **Organization**, **Pull request**, **Pull request review**, **Check suite** | access revocation and the activity feed |
| Where can it be installed | "Only on this account" for one team, "Any account" to share with other orgs | |

Click **Create GitHub App**, then on the app page:
1. Copy the **Client ID**. Note the app's **slug** (it's in the page URL: `github.com/apps/<slug>`).
2. Under **Client secrets**, click **Generate a new client secret** and copy it (shown once).

✅ Check: the app page shows "Device Flow: enabled" under *Optional features* / the checkbox is ticked.

## Step 4. Configure and redeploy
Edit `wrangler.toml` (`[vars]` section):
```toml
GH_CLIENT_ID = "<your Client ID>"
GH_APP_INSTALL_URL = "https://github.com/apps/<your slug>/installations/new"
```
Set the four secrets. Each command asks you to paste the value; they are stored encrypted in Cloudflare, never in a file:
```sh
npx wrangler secret put GH_CLIENT_SECRET      # the client secret from step 3
npx wrangler secret put GH_WEBHOOK_SECRET     # the webhook secret from step 3
npx wrangler secret put JWT_SECRET            # openssl rand -base64 48
npx wrangler secret put TOKEN_ENC_KEY         # openssl rand -base64 48  (a different value)
npx wrangler deploy
node ../scripts/prod-smoke.mjs https://herdr-chat.<your-subdomain>.workers.dev
```
✅ The smoke test ends with `8/8 ok`. ⚠️ Never set `DEV_AUTH` on a deployed Worker: it lets anyone sign in as anyone.

## Step 5. Install the GitHub App
Open your install link (`https://github.com/apps/<slug>/installations/new`), choose the account or org that owns your repos, and select
**All repositories** or specific ones. If an org owner must approve it, GitHub tells you; the chat shows "Install the GitHub App" until it's done.
When you later change the app's permissions, each installation owner gets a request to accept them, and the activity feed stays empty until they do.

## Step 6. Point the mod at your server (every teammate)
Create `~/.config/herdr-app/mods/team-chat/config.json`:
```json
{ "serverUrl": "https://herdr-chat.<your-subdomain>.workers.dev" }
```
Then open **Emanci Chat** from the command palette, press **Sign in with GitHub**, enter the code on github.com/login/device, and you're in the room of the repo you're working in.

✅ Final test, with two people: both open the same repo, both open Emanci Chat. Each sees the other under ONLINE, and a message appears on both sides.
You can send your team this block: *install the mod, create the config file above, open Emanci Chat, sign in.*

## Who can join a room
Rooms are named after a GitHub repository. Access follows GitHub and is re-checked on every connection and by webhook:
private repos need read access; public repos need push access (or org membership). To let anyone who can read a public repo join, add
`PUBLIC_REPO_MIN_PERMISSION = "pull"` under `[vars]`. Removing someone from the repo or org disconnects them.

## Running it
| Task | How |
|---|---|
| Update | `git pull && cd server && npm install && npx wrangler d1 migrations apply herdr-chat --remote && npx wrangler deploy` |
| Watch logs | `npx wrangler tail` |
| Back up accounts | `npx wrangler d1 export herdr-chat --remote --output backup.sql` (holds users and hashed/encrypted tokens: keep it private) |
| Chat history | lives in the per-room Durable Objects, not D1, so it isn't in that export; it is kept 30 days anyway |
| Rotate `JWT_SECRET` | set `JWT_SECRET_PREV` to the old value, then set `JWT_SECRET` to a new one (`wrangler secret put …` for each), and deploy. Open sessions carry on; delete `JWT_SECRET_PREV` an hour later. Even without `_PREV`, clients just refresh silently. |
| Rotate `TOKEN_ENC_KEY` | set `TOKEN_ENC_KEY_PREV` to the old value, then `TOKEN_ENC_KEY` to a new one, and deploy. Each person's stored GitHub token is re-encrypted with the new key the next time it is used. Delete `_PREV` once everyone active has been seen (a month is plenty); anyone left behind simply signs in again. If you skip `_PREV`, everyone signs in again. |
| Remove everything | `npx wrangler delete`, then delete the D1 database and the GitHub App |

## What the server keeps
Messages and images for 30 days (up to 5,000 messages and 200 MB of images per room), deleted messages are removed together with their pictures, presence is held in memory,
and GitHub tokens are encrypted at rest. By hosting the server you are responsible for that data, including any requests from your team to delete it
(`DELETE /me` removes an account, its sessions and its stored tokens, but not messages already written in rooms; those expire after 30 days).

## Troubleshooting
| Symptom | Cause and fix |
|---|---|
| Mod says "Emanci Chat needs a chat server" | `config.json` is missing, isn't valid JSON, or `serverUrl` isn't a web address starting with `https://` |
| "Can't reach the chat server" | wrong `serverUrl`, or the Worker isn't deployed: `curl …/health` |
| Sign-in says "not configured" | `GH_CLIENT_ID`/`GH_CLIENT_SECRET` missing, or Device Flow is off on the GitHub App |
| Code accepted but "Sign-in failed" | the client secret is wrong or was regenerated: `wrangler secret put GH_CLIENT_SECRET` again |
| "Install the GitHub App" | the app isn't installed on that repo's owner; use your install link |
| "No access" to a room | the person lacks access to the repo on GitHub (public repos need push unless you set `PUBLIC_REPO_MIN_PERMISSION`) |
| Signed out unexpectedly | `TOKEN_ENC_KEY` was changed, or the person revoked the app's authorization on GitHub (Settings → Applications); sign in again |
| No PR/CI activity in the room | permissions weren't accepted by the installation's owner, or the webhook URL/secret don't match. GitHub → your app → Advanced → **Recent deliveries** shows each attempt and its response |
| Webhook deliveries show 401 | `GH_WEBHOOK_SECRET` differs from the app's webhook secret |
| Everything worked, then stopped | Cloudflare free daily limit reached: check usage in the dashboard, or move to the Paid plan |

## FAQ
**Can several teams share one server?** Yes. Rooms are per repository, access is checked per person, and the GitHub App can be installed by many orgs
("Any account" in step 3). You then operate a service for others: see the data note above.
**Do I need a domain?** No. The free `workers.dev` address works.
**Can I run it somewhere other than Cloudflare?** Not as-is: it uses Durable Objects and D1.
**Is the dev mode safe to use for a real team?** No. `DEV_AUTH` (local development only) skips GitHub entirely.
