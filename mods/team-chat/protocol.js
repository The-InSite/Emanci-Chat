// Mirrors server/src/protocol.ts (test/mod/chat-state.test.js checks they match).
export const PROTOCOL_VERSION = 1;
export const LIMITS = {
  bodyMax: 4000, frameMax: 16 * 1024, ctxMax: 3, snippetMax: 2000, branchMax: 200, pathMax: 500,
  retentionDays: 30, retentionMessages: 5000, historyPageMax: 100, welcomeBacklog: 50,
  resumeBacklogMax: 500, socketsPerUserPerRoom: 5, imageMax: 1500000, imageRoomMax: 200000000,
};
export const REACTIONS = ["👍", "👎", "❤️", "🎉", "😄", "👀", "✅", "🚀"];
export const REPORT_REASONS = ["spam", "abusive", "private_info", "other"];
export const CLOSE = { badFrame: 4400, reauth: 4401, revoked: 4403, helloTimeout: 4408, replaced: 4409, removed: 4410, version: 4426, abuse: 4429 };
