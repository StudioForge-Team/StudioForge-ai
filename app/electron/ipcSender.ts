import path from "node:path";
import { isTrustedRendererUrl } from "./pathSafety";

/** The one renderer page the app trusts, for navigation and for IPC senders. */
export const RENDERER_INDEX = path.join(__dirname, "..", "dist-renderer", "index.html");

export type IpcSenderEvent = { senderFrame?: { url?: string } | null } | null | undefined;

/**
 * True only when an IPC call comes from the app's own renderer page (or the Vite dev origin
 * while developing). The renderer cannot navigate away, so any other sender is an injected or
 * foreign frame and must not reach the app's actions.
 */
export function isTrustedIpcSender(
  event: IpcSenderEvent,
  rendererIndex: string,
  devUrl?: string,
): boolean {
  return isTrustedRendererUrl(event?.senderFrame?.url ?? "", rendererIndex, devUrl);
}

export type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;
export type IpcHandle = (channel: string, listener: IpcHandler) => void;

/** Wrap a handler registrar so only trusted senders reach the listener. */
export function guardIpcHandle(original: IpcHandle, rendererIndex: string, devUrl?: string): IpcHandle {
  return (channel, listener) =>
    original(channel, (event, ...args) => {
      if (!isTrustedIpcSender(event as IpcSenderEvent, rendererIndex, devUrl)) {
        throw new Error("Blocked an app action from an untrusted page.");
      }
      return listener(event, ...args);
    });
}
