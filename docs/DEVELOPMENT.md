# Developing Emanci Chat

Design spec: `DESIGN.md`. Herdr API findings: `spike.md`. UI mocks: `mocks.html`.

## Run it locally (no GitHub needed)
```sh
# server: DEV_AUTH=1 comes from server/.dev.vars; never set it on a deployed Worker
cd server && npm install
cp .dev.vars.example .dev.vars && cp wrangler.example.toml wrangler.toml
npx wrangler d1 migrations apply herdr-chat --local
npx wrangler dev --port 8787

# mod (from the repo root): link it into Herdr and point it at the dev server
ln -s "$PWD/mods/team-chat" ~/.config/herdr-app/mods/team-chat
echo '{ "serverUrl": "http://localhost:8787", "devLogin": "alice" }' > mods/team-chat/config.json
herdr-app check mods/team-chat
herdr-app do mod.open --name team-chat
```
In dev mode rooms are keyed by `owner/repo`; any dev login can join any room. Two logins on two checkouts of one repo can chat.

## Tests
```sh
node --test test/mod/*.test.js               # mod logic (no Herdr needed)
cd server && npm test && npx tsc --noEmit    # server
node scripts/e2e.mjs                         # needs `wrangler dev` running; end-to-end steps
node scripts/prod-smoke.mjs <server url>     # auth-boundary checks against a deployed server
node scripts/check-publish.mjs               # run before publishing: files, secrets, personal data
```

## Notes
- `server/src/protocol.ts` is mirrored in `mods/team-chat/protocol.js`; a test keeps them equal.
- Herdr's `localStorage` is per (mod, props), and a window and a docked block have different props, so settings and the sign-in live in
  `data/team-chat/shared.json` (`store.js`). Refresh tokens are single-use: copies re-read the file before refreshing (`api.js`).
- After editing the mod, reload by toggling the layout or `mod.open` twice; check `herdr-app status` for errors.
