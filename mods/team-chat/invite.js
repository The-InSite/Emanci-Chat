// Invite messages the person can paste anywhere. Nothing is sent: the mod only copies text to the clipboard.
import { isOwner, isRepoName, isGithubUrl } from "./net-safe.js";

export const PROJECT_URL = "https://github.com/The-InSite/Emanci-Chat";

/** For a teammate who doesn't have the mod yet. Returns null when the room isn't a valid owner/repo. */
export function inviteTeammate(owner, repo) {
  if (!isOwner(owner) || !isRepoName(repo)) return null;
  return `I'm using Emanci Chat in the Herdr App for ${owner}/${repo}: a chat room for everyone on the repo, where access follows your GitHub permissions (private repos stay private). It's free and open source: ${PROJECT_URL}`;
}

/** For the person who can install the GitHub App on an organization. Null unless the install link is a github.com page. */
export function inviteOwner(owner, installUrl) {
  if (!isOwner(owner) || !isGithubUrl(installUrl)) return null;
  return `Could you install the Emanci Chat GitHub App on ${owner}? It lets our team chat in each repo, and only people who already have access to a repo can join its room. It asks for read-only access to repository metadata, pull requests, checks and organization members. Install page: ${installUrl}  ·  About it: ${PROJECT_URL}`;
}
