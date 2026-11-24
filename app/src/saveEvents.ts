/**
 * A tiny bus between the app shell (which owns the chat list) and the Settings surfaces.
 *
 * Chat data lives in the renderer, so the main process cannot build a save by itself. The
 * Settings card asks the shell to save; the shell reports what happened back to the card.
 */
export const SAVE_REQUEST = "studioforge:save-request";
export const SAVE_SYNC = "studioforge:save-sync";
export const SAVE_STATUS = "studioforge:save-status";

export type SaveStatus = Awaited<ReturnType<typeof window.sf.save.status>>;
export type SaveReport = {
  ok: boolean;
  message?: string;
  savedAt?: number | null;
  merged?: boolean;
};

export function requestSave(): void {
  window.dispatchEvent(new Event(SAVE_REQUEST));
}

/** Pull remote work, merge it, then push the result. Used after sign-in and on focus. */
export function requestSync(): void {
  window.dispatchEvent(new Event(SAVE_SYNC));
}

export function reportSave(report: SaveReport): void {
  window.dispatchEvent(new CustomEvent<SaveReport>(SAVE_STATUS, { detail: report }));
}

export function onSaveStatus(handler: (report: SaveReport) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<SaveReport>).detail);
  window.addEventListener(SAVE_STATUS, listener);
  return () => window.removeEventListener(SAVE_STATUS, listener);
}
