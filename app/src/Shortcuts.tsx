import { createPortal } from "react-dom";
import { keyLabel } from "./shortcutText";

const GROUPS: Array<{ title: string; items: Array<{ keys: string[]; action: string }> }> = [
  {
    title: "Chat",
    items: [
      { keys: ["Enter"], action: "Send the message" },
      { keys: ["Shift", "Enter"], action: "New line" },
      { keys: ["Esc"], action: "Stop the reply / cancel an edit / close find or a menu" },
      { keys: ["Ctrl", "N"], action: "New chat" },
      { keys: ["Ctrl", "K"], action: "Search and switch chats" },
      { keys: ["Ctrl", "Shift", "K"], action: "Choose a model" },
      { keys: ["Ctrl", "F"], action: "Find in the conversation" },
    ],
  },
  {
    title: "Editing",
    items: [
      { keys: ["Ctrl", "Z"], action: "Undo" },
      { keys: ["Ctrl", "Y"], action: "Redo (Ctrl+Shift+Z also works)" },
      { keys: ["Ctrl", "X"], action: "Cut" },
      { keys: ["Ctrl", "C"], action: "Copy" },
      { keys: ["Ctrl", "V"], action: "Paste" },
      { keys: ["Ctrl", "A"], action: "Select all" },
    ],
  },
  {
    title: "Window",
    items: [
      { keys: ["Ctrl", "B"], action: "Show or hide the sidebar" },
      { keys: ["Ctrl", "Shift", "S"], action: "Show or hide the Studio panel" },
      { keys: ["Ctrl", "Shift", "L"], action: "Switch light and dark theme" },
      { keys: ["?"], action: "Show this list" },
    ],
  },
  {
    title: "Panels",
    items: [
      { keys: ["←", "→"], action: "Resize a focused panel divider" },
      { keys: ["Shift", "←", "→"], action: "Resize faster" },
    ],
  },
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  return createPortal(
    <div className="menu-backdrop" onClick={onClose}>
      <div className="menu shortcuts" role="dialog" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          <div>
            <div className="menu-title">Keyboard shortcuts</div>
            <div className="muted menu-sub">Standard edit keys work in every text field.</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="shortcut-body">
          {GROUPS.map((g) => (
            <div key={g.title} className="shortcut-group">
              <div className="side-label" style={{ padding: "4px 0 6px" }}>{g.title}</div>
              {g.items.map((item) => (
                <div key={item.action} className="shortcut-row">
                  <span className="shortcut-keys">
                    {item.keys.map((k) => (
                      <kbd key={k}>{keyLabel(k)}</kbd>
                    ))}
                  </span>
                  <span>{item.action}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
