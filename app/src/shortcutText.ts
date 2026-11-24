/** Keyboard hints use the modifier names the current desktop actually has. */
const IS_MAC =
  typeof navigator !== "undefined" &&
  /mac/i.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`);

const MAC_KEYS: Record<string, string> = {
  Ctrl: "⌘",
  Cmd: "⌘",
  Command: "⌘",
  Shift: "⇧",
  Alt: "⌥",
  Option: "⌥",
  Enter: "↩",
  Esc: "esc",
};

/** One key cap in the shortcuts dialog. */
export function keyLabel(key: string): string {
  return IS_MAC ? MAC_KEYS[key] ?? key : key;
}

/** An inline hint such as `Ctrl+N` or `⌘N`. */
export function shortcutText(...keys: string[]): string {
  return IS_MAC ? keys.map(keyLabel).join("") : keys.join("+");
}
