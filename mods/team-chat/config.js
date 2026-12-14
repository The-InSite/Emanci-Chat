// Static settings come from config.json next to the mod (optional); see config.example.json.
import { readTextFile, appHome } from "herdr";

export const DEFAULTS = {
  serverUrl: "",                       // the chat server you deploy (see SELF-HOSTING.md); empty shows setup instructions
  devLogin: null,                      // dev server only: sign in without GitHub as this login
  notifyMode: "mentions",              // mentions | all | mute
  sharePresenceBranch: false,
};

export async function loadConfig() {
  try {
    const raw = await readTextFile(`${appHome()}/mods/team-chat/config.json`);
    const j = JSON.parse(raw);
    const out = { ...DEFAULTS };
    if (typeof j.serverUrl === "string" && /^https?:\/\/[^\s]+$/.test(j.serverUrl)) out.serverUrl = j.serverUrl.replace(/\/+$/, "");
    if (typeof j.devLogin === "string" && /^[A-Za-z0-9-]{1,39}$/.test(j.devLogin)) out.devLogin = j.devLogin;
    if (["mentions", "all", "mute"].includes(j.notifyMode)) out.notifyMode = j.notifyMode;
    if (typeof j.sharePresenceBranch === "boolean") out.sharePresenceBranch = j.sharePresenceBranch;
    return out;
  } catch {
    return { ...DEFAULTS };
  }
}
