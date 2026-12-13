/** The one owner of the mode names and labels used by the renderer, preload and main process. */
export const CHAT_MODES = [
  { id: "Build", label: "Build", title: "Plan, check and verify every change in Studio" },
  { id: "Plan", label: "Plan", title: "Inspect and plan without changing Studio" },
] as const;

export type ChatMode = (typeof CHAT_MODES)[number]["id"];

export function normalizeChatMode(value: unknown): ChatMode {
  return CHAT_MODES.find((mode) => mode.id === value)?.id ?? "Build";
}
