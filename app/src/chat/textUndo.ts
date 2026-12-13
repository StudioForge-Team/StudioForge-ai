/**
 * App-wide undo for plain text fields. Electron's edit menu supplies the standard keys, but a
 * React controlled input loses the browser's undo stack whenever the app rewrites its value
 * (clear a search, restore a prompt, rename a chat). This controller keeps one history per field
 * and handles Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z itself.
 *
 * The composer is excluded: it has a React state history in useChatSession, because its draft is
 * tied to the active chat and must reset on a switch.
 */
import {
  createComposerHistory,
  recordComposerChange,
  redoComposer,
  undoComposer,
  type ComposerHistory,
} from "./composerHistory";

type Editable = HTMLInputElement | HTMLTextAreaElement;

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "range", "color"]);
const COMPOSER = "composer-input";
const histories = new WeakMap<Editable, ComposerHistory>();

function editable(target: EventTarget | null): Editable | null {
  if (target instanceof HTMLTextAreaElement) {
    return target.classList.contains(COMPOSER) ? null : target;
  }
  if (target instanceof HTMLInputElement) {
    return NON_TEXT_INPUTS.has(target.type.toLowerCase()) ? null : target;
  }
  return null;
}

function historyFor(field: Editable): ComposerHistory {
  let history = histories.get(field);
  if (!history) {
    history = createComposerHistory(field.value);
    histories.set(field, history);
  }
  return history;
}

/** Write a restored value through the native setter so React's change tracker sees it. */
function applyValue(field: Editable, value: string): void {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(field, value);
  else field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  try {
    field.setSelectionRange(value.length, value.length);
  } catch {
    // Input types such as number have no selection range.
  }
}

export function installTextUndo(): () => void {
  const onFocus = (event: FocusEvent) => {
    const field = editable(event.target);
    if (field) historyFor(field);
  };
  const onInput = (event: Event) => {
    const field = editable(event.target);
    if (!field) return;
    recordComposerChange(historyFor(field), field.value);
  };
  const onKey = (event: KeyboardEvent) => {
    const field = editable(event.target);
    if (!field) return;
    // A focus event is not guaranteed (for example in an offscreen window). The first key
    // records the value from before typing, so the history still has a baseline.
    historyFor(field);
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const wantUndo = key === "z" && !event.shiftKey;
    const wantRedo = (key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey);
    if (!wantUndo && !wantRedo) return;
    const history = historyFor(field);
    const value = wantUndo ? undoComposer(history, field.value) : redoComposer(history, field.value);
    // No history step: leave the key to the native menu role.
    if (value === null) return;
    event.preventDefault();
    event.stopPropagation();
    applyValue(field, value);
  };

  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("input", onInput, true);
  window.addEventListener("keydown", onKey, true);
  return () => {
    document.removeEventListener("focusin", onFocus, true);
    document.removeEventListener("input", onInput, true);
    window.removeEventListener("keydown", onKey, true);
  };
}
