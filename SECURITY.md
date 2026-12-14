# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub: **Security → Report a vulnerability** on this repository
(private vulnerability reporting). Include what you found, how to reproduce it, and the impact you expect.

You can expect an acknowledgement within a few days. Please give us a reasonable chance to fix the problem
before you disclose it publicly; we will credit you in the changelog if you like.

## What is in scope

- The Worker in `server/` (sign-in, sessions, room access checks, WebSocket, image storage, webhooks).
- The mod in `mods/team-chat/` (what it runs on a user's machine, what it downloads and shares).

Out of scope: problems in GitHub, Cloudflare or Herdr themselves, and servers run by other people
(report those to whoever hosts them).

## Things worth knowing

- **Messages are not end-to-end encrypted.** Whoever runs the server can read every room on it.
- **The mod runs with your user's permissions**, like every Herdr mod. Install a tagged release and read
  the diff before updating.
- **Sharing terminal output can leak secrets.** `/term` shows the text for review and warns about common
  credential shapes, but the check is pattern-based and can miss things. Read it before you press Enter.
- **Sign-in uses GitHub's device flow.** Only enter a code that your own Herdr window just showed you,
  and check that the page names the app you expect.
- **Never set `DEV_AUTH=1` on a deployed server.** It is a local-testing switch; the server also refuses
  it for any request that does not come from `localhost`, but do not rely on that alone.
