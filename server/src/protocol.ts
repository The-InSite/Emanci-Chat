// Protocol constants. Mirrored in mods/team-chat/protocol.js; keep the two in step.
export const PROTOCOL_VERSION = 1;

export const LIMITS = {
  bodyMax: 4000,
  frameMax: 16 * 1024,
  ctxMax: 3,
  snippetMax: 2000,
  branchMax: 200,
  pathMax: 500,
  retentionDays: 30,
  retentionMessages: 5000,
  historyPageMax: 100,
  welcomeBacklog: 50,
  resumeBacklogMax: 500,
  socketsPerUserPerRoom: 5,
  imageSidePx: 8000,       // longest side accepted (the mod sends ≤ 1600); bigger is almost certainly a decompression bomb
  imagePixels: 16_000_000, // total pixels: 16 MP decodes to ~64 MB; a solid 20000×20000 PNG fits in 1.5 MB but needs ~1.6 GB
  imageMax: 1500000,       // bytes per image (a DO row is capped at 2 MB)
  imageRoomMax: 200000000, // bytes of images stored per room
} as const;

// Why someone reports a message: a fixed list, so a report cannot carry arbitrary text from the reporter.
export const REPORT_REASONS = ["spam", "abusive", "private_info", "other"] as const;

// Reactions are a fixed set so a client can't smuggle arbitrary text through them.
export const REACTIONS = ["👍", "👎", "❤️", "🎉", "😄", "👀", "✅", "🚀"] as const;

export const ERRORS = [
  "unauthorized", "token_expired", "not_a_member", "app_not_installed", "rate_limited",
  "invalid_frame", "body_too_long", "empty_body", "duplicate", "not_author",
  "edit_window_closed", "not_moderator", "target_is_moderator", "muted", "room_not_found", "version_unsupported", "internal",
] as const;
export type ErrorCode = (typeof ERRORS)[number];

// Sent as {t:"closing", code} before the socket closes, because the Herdr websocket client
// does not expose close codes.
export const CLOSE = {
  badFrame: 4400, reauth: 4401, revoked: 4403, helloTimeout: 4408,
  replaced: 4409, removed: 4410, version: 4426, abuse: 4429,
} as const;
