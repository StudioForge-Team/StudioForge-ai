/**
 * Second lock for the app's IPC actions: only the app's own renderer page may call them.
 *
 * main.ts imports this module before any other app module, so every ipcMain.handle call made
 * when the other modules load goes through the guarded version. The renderer is already
 * sandboxed, has a strict content policy and cannot navigate away; this guard means an injected
 * or foreign frame still cannot reach settings, files, Studio or the local engine.
 */
import { ipcMain } from "electron";
import { RENDERER_INDEX, guardIpcHandle, type IpcHandle } from "./ipcSender";

let installed = false;

export function installIpcSenderGuard(devUrl: string | undefined = process.env.VITE_DEV_URL): void {
  if (installed) return;
  installed = true;
  const guarded = guardIpcHandle(ipcMain.handle.bind(ipcMain) as IpcHandle, RENDERER_INDEX, devUrl);
  (ipcMain as unknown as { handle: typeof ipcMain.handle }).handle =
    guarded as unknown as typeof ipcMain.handle;
}

installIpcSenderGuard();
