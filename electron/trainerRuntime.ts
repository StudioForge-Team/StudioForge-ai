import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

/**
 * The packaged app carries its own Windows Python + PyTorch CPU runtime. Keeping the trainer on
 * that interpreter means a clean PC needs no Python install, no pip, and no admin rights.
 */
export function portableTrainerPython(platform: NodeJS.Platform = process.platform): string | null {
  // The portable Python runtime is Windows-only. A checkout copied from Windows can leave
  // trainer/runtime behind on macOS; never hand that .exe to a Mac trainer or import job.
  if (platform !== "win32") return null;
  const file = app.isPackaged
    ? path.join(process.resourcesPath, "trainer", "runtime", "python.exe")
    : path.join(app.getAppPath(), "trainer", "runtime", "python.exe");
  try {
    return fs.existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/** The command to spawn. A development checkout can still use the machine's Python. */
export function trainerPython(): string {
  return portableTrainerPython() ?? (process.platform === "win32" ? "python" : "python3");
}

/**
 * The portable runtime is complete on its own. Stop Python from also reading the user's global
 * site-packages, which can contain a different torch build or a broken package. A separately
 * discovered GPU Python is the opposite: it needs its own site-packages, so portable:false
 * leaves that path visible.
 */
export function trainerEnv(extra: NodeJS.ProcessEnv = {}, options: { portable?: boolean } = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  const portable = options.portable ?? Boolean(portableTrainerPython());
  if (portable) {
    env.PYTHONNOUSERSITE = "1";
    env.PYTHONUTF8 = "1";
    // The runtime is installed read-mostly and already pruned. Letting Python write __pycache__
    // beside torch would recreate tens of megabytes of bytecode on the user's disk; imports are
    // a fraction slower, training itself is unchanged.
    env.PYTHONDONTWRITEBYTECODE = "1";
  }
  return env;
}

export function trainerRuntimeLabel(): string {
  return portableTrainerPython() ? "portable runtime" : "system Python";
}
