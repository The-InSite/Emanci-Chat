export interface Env {
  ROOM: DurableObjectNamespace;
  DB: D1Database;
  JWT_SECRET: string;
  TOKEN_ENC_KEY: string;
  /** Optional: the previous values while rotating (see SELF-HOSTING.md). Remove them once rotation is done. */
  JWT_SECRET_PREV?: string;
  TOKEN_ENC_KEY_PREV?: string;
  GH_CLIENT_ID?: string;
  GH_CLIENT_SECRET?: string;
  GH_WEBHOOK_SECRET?: string;
  GH_APP_INSTALL_URL?: string;
  /** "1" enables /auth/dev/login and bypasses GitHub checks for dev users. NEVER set in production. */
  DEV_AUTH?: string;
  /** "push" (default) or "pull": minimum permission to join a PUBLIC repo room. */
  PUBLIC_REPO_MIN_PERMISSION?: string;
}
