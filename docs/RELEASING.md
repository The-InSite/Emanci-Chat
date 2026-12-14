# Releasing

People should install a **tagged release**, not whatever is on `main`. A tag is a fixed, reviewable snapshot: anyone can read the diff between two tags before updating.

## Cutting a release

1. Make sure `main` is green:
   ```
   cd server && npm test && npx tsc --noEmit && cd ..
   node --test test/mod/*.test.js
   node scripts/check-publish.mjs
   ```
   and, with `npx wrangler dev` running in `server/`: `node scripts/e2e.mjs` and `node scripts/abuse.mjs`.
2. Move the **Unreleased** section of `CHANGELOG.md` under a new version heading with today's date, and say whether the server needs a migration or deploy.
3. Commit: `git commit -am "Release vX.Y.Z"`.
4. Tag it (annotated, and signed if you have a signing key set up: `git config user.signingkey`):
   ```
   git tag -a vX.Y.Z -m "Emanci Chat vX.Y.Z"      # add -s instead of -a to sign
   git push origin main vX.Y.Z
   ```
5. Create a GitHub release from the tag (copy the changelog section). Mention if self-hosters must run `wrangler d1 migrations apply` and `wrangler deploy`.

## Versioning

- Patch (1.0.x): fixes, no protocol or schema change.
- Minor (1.x.0): new features, additive server changes (new migration is fine).
- Major (x.0.0): the protocol version changes and old mods stop working with new servers.

## Telling users

README says: install a tagged release and read the diff before you update. After updating the mod, restart Herdr or switch layouts once, because a running copy keeps the old code until it is reloaded.
