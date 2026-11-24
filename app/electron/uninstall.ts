import { app, ipcMain } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { studioForgeRoot } from "./storagePaths";
import { buildUninstallPaths, type UninstallDataOptions } from "./uninstallPlan";

export type UninstallInfo = {
  supported: boolean;
  version: string;
  installDir: string | null;
  /** The platform that produced this report, so Settings can explain how apps are removed there. */
  platform: string;
  reason?: string;
};

export type UninstallResult = {
  ok: boolean;
  message: string;
};

type Hooks = {
  /** Stop background work and release files before the app closes. */
  prepare?: () => void | Promise<void>;
  /** Called only after the helper is successfully scheduled, just before the app quits. */
  quitting?: () => void;
};

const UNINSTALLER_NAME = "Uninstall StudioForge AI.exe";
let uninstallRunning = false;

function installDirectory(): string {
  return path.dirname(app.getPath("exe"));
}

function uninstallerPath(): string | null {
  if (process.platform !== "win32" || !app.isPackaged) return null;
  const candidate = path.join(installDirectory(), UNINSTALLER_NAME);
  try {
    return fs.statSync(candidate).isFile() ? candidate : null;
  } catch {
    return null;
  }
}

function uninstallInfo(): UninstallInfo {
  const version = app.getVersion();
  const installDir = app.isPackaged ? installDirectory() : null;
  if (process.platform !== "win32") {
    return {
      supported: false,
      version,
      installDir,
      platform: process.platform,
      reason:
        process.platform === "darwin"
          ? "macOS apps are removed by dragging StudioForge AI from Applications to the Trash."
          : "Uninstall is available on Windows and macOS.",
    };
  }
  if (!app.isPackaged) {
    return {
      supported: false,
      version,
      installDir,
      platform: process.platform,
      reason: "Uninstall is available in the installed app. This is a development or unpacked build.",
    };
  }
  if (!uninstallerPath()) {
    return {
      supported: false,
      version,
      installDir,
      platform: process.platform,
      reason: "The uninstaller was not found next to StudioForge AI. Reinstall the app to repair it.",
    };
  }
  return { supported: true, version, installDir, platform: process.platform };
}

function readOptions(raw: unknown): UninstallDataOptions {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    preferences: input.preferences === true,
    chats: input.chats === true,
    models: input.models === true,
    training: input.training === true,
    updates: input.updates === true,
  };
}

/** PowerShell single-quoted string literal; embedded apostrophes are doubled. */
function psString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * The app cannot delete its own locked profile while it is running, and the NSIS uninstaller
 * needs the app closed. This starts a detached PowerShell helper that waits for this process to
 * exit, removes only the selected paths, then launches the installer's uninstaller.
 */
function scheduleUninstall(options: UninstallDataOptions, uninstaller: string): boolean {
  const localAppData =
    process.env.LOCALAPPDATA ?? path.join(app.getPath("home"), "AppData", "Local");
  const paths = buildUninstallPaths({
    userData: app.getPath("userData"),
    localRoot: studioForgeRoot(),
    localAppData,
    options,
  });
  const pathList = paths.map(psString).join(", ");
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue';",
    `$proc = Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue;`,
    "if ($proc) { $proc.WaitForExit(60000) | Out-Null };",
    "Start-Sleep -Milliseconds 800;",
    `$paths = @(${pathList});`,
    "foreach ($p in $paths) {",
    "  if ($p -and (Test-Path -LiteralPath $p)) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue }",
    "};",
    `Start-Process -FilePath ${psString(uninstaller)} -ArgumentList @('/S', '/currentuser') -Wait -WindowStyle Hidden;`,
  ].join(" ");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const powershell = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );

  try {
    const child = spawn(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        encoded,
      ],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    child.unref();
    return Boolean(child.pid);
  } catch {
    return false;
  }
}

export function registerUninstallIpc(hooks: Hooks = {}): void {
  ipcMain.handle("uninstall:info", () => uninstallInfo());

  ipcMain.handle("uninstall:run", async (_event, raw: unknown): Promise<UninstallResult> => {
    if (uninstallRunning) {
      return { ok: false, message: "The uninstall is already starting." };
    }
    const uninstaller = uninstallerPath();
    if (!uninstaller) {
      return {
        ok: false,
        message: uninstallInfo().reason ?? "The StudioForge AI uninstaller could not be found.",
      };
    }

    uninstallRunning = true;
    try {
      await hooks.prepare?.();
    } catch (error) {
      uninstallRunning = false;
      return {
        ok: false,
        message: error instanceof Error ? error.message : "The app could not prepare to uninstall.",
      };
    }

    if (!scheduleUninstall(readOptions(raw), uninstaller)) {
      uninstallRunning = false;
      return { ok: false, message: "Windows could not start the uninstaller." };
    }

    hooks.quitting?.();
    // Give the IPC response and the confirmation state time to reach the renderer before closing.
    setTimeout(() => app.quit(), 500);
    return { ok: true, message: "StudioForge AI is closing so the uninstaller can finish." };
  });
}
