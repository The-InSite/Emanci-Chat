# Roadmap

Direction, not promises. Items move when real teams ask for them. Security work and its status live in [THREAT-MODEL.md](THREAT-MODEL.md).

## Next

- **First-run experience.** A room is useful even when you are alone in it: a "what changed since you were away" summary (PRs, reviews, CI) and a clearer empty state.
- **Browser client** on the same server, so a contributor without Herdr can join from a link. This is the biggest adoption lever, because today only Herdr users can take part.
- **Moderation.** Done: maintainers and admins delete others' messages, mute and remove people (all logged). Also done: reporting a message and a moderation pane (reports and log). Next: remove all of one person's messages in one step, an appeal path. Required before offering open public rooms.
- **Presence batching.** Joins are announced one by one, so a mass join costs the square of the crowd (150 people is comfortable, 500 is slow). Coalesce them.
- **Account erasure.** Track which rooms an account used so `DELETE /me` can remove its messages too.

## Invitation mechanisms (later)

The goal is to help a team bring its own people in. The rule for every item below: **we never contact anyone on their behalf, never scrape or message people from contributor lists, and anything that posts to GitHub is opt-in per repository and sent once.** GitHub's rules on unsolicited messages apply, and so does common sense.

Ordered roughly by effort against payoff:

| # | Mechanism | How it works | Effort |
|---|---|---|---|
| 1 | **Copy invite message** | An "Invite teammates" button copies a ready-made note (what it is, the install line for the GitHub App, the one-line setup) for you to paste into your own team channel. Nothing is sent by us. | Small |
| 2 | **One-line install for an agent** | A "Copy install line" action for the Herdr gallery's *ask your agent to add …* flow, so a teammate gets set up in one paste. | Small |
| 3 | **Mention a person who is not here** | When you @-mention a collaborator who has never joined, offer to copy a short invitation to them. The message is yours to send. | Small |
| 4 | **Room invite link** (`/join/owner/repo`) | A landing page that explains the room, asks the visitor to sign in with GitHub, and only then says whether they have access (no hint about private repos before sign-in). Then it opens the browser client or shows the install steps. | Medium |
| 5 | **Org admin setup page** | After an admin installs the GitHub App, show a checklist and a message to share with the team, plus the server address to put in `config.json`. | Medium |
| 6 | **Browser client** (see Next) | The link in 4 can open the chat directly, with no install. | Large |
| 7 | **README badge** | A small image, "chat: N online", for repositories that opt in. Aggregate count only. | Medium |
| 8 | **Recommended-mods convention** | Propose to Herdr that a repository can list the mods its contributors should use (a file in the repo), so Herdr can offer them when someone opens it. | Outside our control |
| 9 | **Opt-in repository notice** | If a repository admin enables it, the GitHub App posts one comment in an issue or discussion saying a chat room exists. Never mentions individuals, never repeats. | Medium, needs care |
| 10 | **Mention digests** | An opt-in email or Slack digest when someone is @-mentioned and has not opened the chat, with a link back. | Large |
| 11 | **GitHub Marketplace listing** | Discovery from the GitHub side, and a billing path if a hosted plan exists. Needs publisher verification. | Large |

Mechanisms 1 to 3 need no server changes beyond a link. 4 to 6 belong together.

## Hosting (if offered)

Free hosted beta with caps and a kill switch, terms and privacy policy, usage metering, an independent penetration test, then paid plans. Self-hosting stays free and documented.

## Smaller items

Settings screen, auto-away, pinned messages and a room topic, message search, unread markers for other rooms, syntax highlighting in code blocks, "who is on which branch" view, Windows and Linux testing for the image features.
