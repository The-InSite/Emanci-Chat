// Window size presets and the docked layout. Pure: no Herdr imports, so it can be tested.

export const DOCK_ID = "team-chat-dock";
export const DOCK_LAYOUT = "main-chat";
export const SIZES = {
  compact: { label: "Compact", window: [540, 400], dock: 300 },
  normal: { label: "Normal", window: [780, 560], dock: 400 },
  large: { label: "Large", window: [960, 640], dock: 560 },
};
export const SIZE_KEYS = Object.keys(SIZES);
export const sizeKey = (v) => (SIZE_KEYS.includes(v) ? v : "normal");

/** The key whose window size is closest to what the window actually is (to notice a stale size after a restart). */
export function nearestSize(w, h) {
  let best = "normal", d = Infinity;
  for (const k of SIZE_KEYS) { const [sw, sh] = SIZES[k].window; const x = Math.abs(sw - w) + Math.abs(sh - h); if (x < d) { d = x; best = k; } }
  return { key: best, exact: d <= 8 };
}

/**
 * A copy of a layout tree with the chat docked as a column inside `sheet`, after the existing panel.
 * Returns null if the tree has no `sheet` row (a layout we don't know how to extend).
 * Idempotent: a tree that already has the dock comes back unchanged.
 */
export function withDock(tree, px = SIZES.normal.dock) {
  if (!tree || typeof tree !== "object") return null;
  const copy = JSON.parse(JSON.stringify(tree));
  if (hasDock(copy)) return copy;
  let found = false;
  const walk = (n) => {
    if (!n || typeof n !== "object" || found) return;
    if (n.id === "sheet" && Array.isArray(n.children)) {
      n.children.push({ id: DOCK_ID, type: "block", size: { px }, content: { mod: "team-chat" } });
      found = true; return;
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(copy);
  return found ? copy : null;
}

export const hasDock = (tree) => JSON.stringify(tree ?? {}).includes(`"${DOCK_ID}"`);

/** A spot that keeps any preset fully on a normal screen: logical px from the top-left. */
export const SAFE_SPOT = { x: 420, y: 80 };
