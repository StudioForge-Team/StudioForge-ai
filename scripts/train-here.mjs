/**
 * A small, capped training run on this computer - no account, no cloud.
 *
 *   node scripts/train-here.mjs [steps]
 *
 * Defaults to 3,000 steps (a few minutes) on 4 CPU threads with below-normal priority, so the
 * machine stays usable. Writes the model plus run-status.json into the app's private imports folder,
 * where the app installs it automatically.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const steps = Number(process.argv[2] ?? 3000);
const storageRoot = process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Application Support", "StudioForge")
  : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "StudioForge");
const trainerDir = path.join(storageRoot, "trainer");
const importsDir = path.join(storageRoot, "imports");
const portable = path.join(import.meta.dirname, "..", "trainer", "runtime", "python.exe");
// macOS and Linux have no bare `python` on a clean install; the dev trainer uses python3 there.
const python = fs.existsSync(portable) ? portable : process.platform === "win32" ? "python" : "python3";
fs.mkdirSync(importsDir, { recursive: true });

const cache = path.join(trainerDir, "scenes_cache.npz");
if (!fs.existsSync(cache)) {
  console.error(`No scene cache at ${cache}. Run the app's trainer once so it downloads the corpus.`);
  process.exit(1);
}

const checkpoint = path.join(trainerDir, "own-unet.pt");
const args = [
  "trainer/train_unet.py",
  "--cache", cache,
  "--out", checkpoint,
  "--steps", String(steps),
  "--batch", "8",
  "--threads", "4",
  "--eval-every", "250",
  "--export-json", path.join(importsDir, "own-model.json"),
];
// Continue the spatial U-Net the app is actually using. Starting from zero threw away every
// previous pass and made a short manual run produce a model the app would not adopt.
if (fs.existsSync(checkpoint)) {
  args.push("--resume", checkpoint);
  console.log(`continuing from ${checkpoint}`);
}

const priorityNote = process.platform === "win32" ? " at below-normal priority" : "";
console.log(`training ${steps} steps on 4 CPU threads${priorityNote}...`);
const child = spawn(python, args, {
  stdio: "inherit",
  env: { ...process.env, OMP_NUM_THREADS: "4", MKL_NUM_THREADS: "4", ...(python !== "python" ? { PYTHONNOUSERSITE: "1", PYTHONUTF8: "1" } : {}) },
});

// Keep the desktop responsive: Windows lets us demote the process priority; macOS and Linux
// leave it at normal priority, and the thread cap still bounds the load.
if (process.platform === "win32") {
  try {
    execFileSync("powershell", [
      "-NoProfile",
      "-Command",
      `(Get-Process -Id ${child.pid}).PriorityClass = 'BelowNormal'`,
    ], { stdio: "ignore" });
  } catch {
    // Priority is a nicety; the thread cap already keeps usage modest.
  }
}

child.on("exit", (code) => {
  if (code === 0) {
    console.log(`done - ${path.join(importsDir, "own-model.json")}`);
    console.log("StudioForge AI installs it from the imports folder by itself.");
  } else {
    console.error(`training exited with code ${code}`);
  }
  process.exit(code ?? 1);
});
