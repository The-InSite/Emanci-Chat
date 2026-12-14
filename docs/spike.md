# Phase 0 spike — what the real Herdr App API gives us

Source: `~/.config/herdr-app/AGENTS.md`, `herdr.d.ts`, `gpui-kit.d.ts` (Herdr app / gpui-shell 0.7.1) and the shipped mods (`toast`, `prompt`, `ricochet`).
Verified by reading docs and code; **not yet verified by running the mod in the live app** (do that after the first install, see README).

## Resolved assumptions

| DESIGN.md assumption | Reality | Consequence |
|---|---|---|
| Manifest `herdr.mod.json`, TypeScript/Zod in the mod | A mod is a **folder** `~/.config/herdr-app/mods/<name>/` with `main.js` (default-exports a `View` subclass) + `mod.json`. Plain ES2022 JS, no bundler, `jsconfig.json` + `checkJs`. | Mod is plain JS with JSDoc. Server stays TypeScript. Protocol constants are duplicated (`mod/protocol.js`, `server/src/protocol.ts`); a test asserts they match. |
| Floating window | `mod.json`: `"overlay": {"kind":"window","key":"team-chat","keep":true,"width":780,"height":560}`; `palette` entry adds a Command Palette item (`mod.open {name}`). `focusable: true` for keyboard. | Exactly as designed. |
| Global hotkey via mod API | No mod hotkey API. Keys live in `keys.json` (`"cmd-shift-m": "mod.open:team-chat"`). | README tells the user to add one line to `keys.json`; do not edit it automatically. In-window shortcuts use `on_key_down`. |
| `websocket` module | `import { WebSocket } from "websocket"`; `WebSocket.connect(url, {headers})` → `{read(), write(), close()}`. **No close code/reason is exposed**; `Authorization`/credential headers are refused. | Ticket goes in the query string (already designed: 60 s, single-use). Server must send a final `{t:"closing", code, reason}` frame **before** closing, and the client reads that instead of the close code. Reconnect loop runs inside `cx.spawn`. |
| Git remote | `exec("git", args, {cwd, on})` works; `on: space.machine` runs on remote machines. `spaces()` gives `folder`, `branch`, `machine`. `focused()` gives `space`, `cwd`. | Room detection uses `focused().cwd` (fallback: active space `folder`) and passes `on` for remote machines. Branch for presence/`/branch` comes free from `SpaceInfo.branch`. |
| `shared()` is private persistence | **`shared(key)` is readable and writable by every mod** and is stored in plain `shared.json`. | Never store tokens there. Session tokens go in `localStorage` (per mod+props) — still plain-on-disk, so keep access JWT 30 min and refresh token rotating (already designed). Settings/outbox/cache can use `localStorage` too. |
| Status-bar unread badge | `setBadge(text)` sets the **Dock icon** badge (macOS); `setWindowTitle()` also exists. | Total unread → `setBadge`. Per-room unread stays in the window header. |
| Toast click opens chat | `notify({title, body, level, action:{name,args}})`; toast runs the command on click. | Action = `mod.open` with `{name:"team-chat"}`. (Note `mod.open` *toggles*; open only when closed — check `placement`/own state, or use a dedicated command via `nextCommand()`.) |
| Multiline `Input`, Enter/Shift+Enter | `TextareaState.new({placeholder, rows})` with `set_auto_grow(min,max)`, events `change`/`submit`, inline **tokens** (`replace_with_token`) — ideal for @mention chips. | Use `Textarea` for the composer. Verify in the app which key fires `submit` (Enter vs Cmd+Enter) in the first live test. |
| `v_virtual_list` variable heights | Exists in `gpui-base`; **needs a definite height from its container**. `list` from `gpui-kit` handles its own position (pair with `Scrollbar`). | Start with `overflow_y_scrollbar` + `ScrollHandle` (`scroll_to_item`, `offset()`, `content_size()`) for v1; keep the last ~200 messages rendered; move to `list` if profiling says so. |
| Alpha colors | Theme exposes named colors incl. `selected`, `selection`, `accent`, `dim`, `popover`, `solid`, `working/blocked/done`. No documented alpha helper. | Mention chip bg = `t.selected`; success/danger dots = `t.done` / `t.blocked`. No hard-coded hexes needed. |
| Animation | Use `.frames()`, `.loop("opacity")`, `svg().spin()`; never timers. | Skeleton loader uses `.loop("opacity", {from:.4,to:1,period:1200})`; no spinners via timers. |
| Check tool | `herdr-app check <mod dir>` loads and renders the mod. `checking()` is true during a check. | Gate network/timers with `if (checking()) return;` in `init`. Run in CI-like script. |

## Theme token mapping (replaces the table in DESIGN.md §1.4)

| Use | Token |
|---|---|
| Window bg / message area | `background` |
| Sidebar, code blocks, chips | `surface` |
| Header and composer chrome | `chrome` |
| Popovers, hover action bar | `popover` / `raised` |
| Row hover | `hover` |
| Selected / mention chip bg | `selected` |
| Borders / stronger input border | `border` / `input` |
| Text / secondary / faint | `foreground` / `muted` / `dim` |
| Accent, my mentions, send button | `accent` + `accent_foreground`, or `solid` + `solid_foreground` |
| Online / reconnecting / error dot | `done` / `working` / `blocked` |

## Other things worth knowing
- Mods hot-reload on save; a broken save keeps the old version running (see `herdr-app status`).
- `cx` must never be stored; every callback receives its own.
- No `setTimeout` — use `cx.timer.after/every`.
- Modules run once per source version and are shared by copies: no instance state at module scope.
- `exec` and `fetch` are unrestricted for mods (trusted code).
