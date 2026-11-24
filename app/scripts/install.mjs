// Installs the freshly packaged build over the copy on this machine, so shipping an update is one
// command (`npm run ship`).
//
// Two details this handles that a shell one-liner gets wrong:
//   * Git Bash rewrites `/S` into a path, so the installer opens its welcome page and waits forever.
//     Node passes the argument through untouched.
//   * The installer cannot replace files a running copy holds, so the installed app is stopped first
//     — by full exe path, never by image name, so another build on the machine is left alone.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

if (process.platform !== "win32") {
  console.error("install: the NSIS install loop is Windows-only. On macOS, use the packaged .dmg.");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const releaseDir = path.join(root, "release");
const installedExe = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "StudioForge AI", "StudioForge AI.exe");
const installedAsar = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "StudioForge AI", "resources", "app.asar");

const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const setup = fs
  .readdirSync(releaseDir)
  .filter((f) => /\.exe$/i.test(f) && !/__uninstaller\.exe$/i.test(f))
  .map((f) => ({ f, at: fs.statSync(path.join(releaseDir, f)).mtimeMs }))
  .sort((a, b) => b.at - a.at)[0];

if (!setup) {
  console.error("No installer found in release/. Run npm run package first.");
  process.exit(1);
}
const installer = path.join(releaseDir, setup.f);

function stopInstalledApp() {
  if (!fs.existsSync(installedExe)) return 0;
  const query = [
    "Get-CimInstance Win32_Process -Filter \"Name='StudioForge AI.exe'\"",
    `| Where-Object { $_.ExecutablePath -eq '${installedExe.replace(/'/g, "''")}' }`,
    "| ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }",
  ].join(" ");
  const res = spawnSync("powershell", ["-NoProfile", "-Command", query], { encoding: "utf8" });
  return (res.stdout ?? "").trim().split(/\s+/).filter(Boolean).length;
}

const stopped = stopInstalledApp();
console.log(`StudioForge AI v${version}: ${stopped ? `stopped ${stopped} running process${stopped === 1 ? "" : "es"}` : "no running copy"}`);

// NSIS preserves the last registered install directory unless /D is explicit. The active
// AppData copy may not be that directory, so target it directly.
const child = spawn(installer, ["/S", `/D=${path.dirname(installedExe)}`], { stdio: "ignore" });
console.log(`Installing ${setup.f}…`);

const deadline = Date.now() + 5 * 60_000;
const exit = new Promise((resolve) => {
  child.once("exit", (code) => resolve(code));
  child.once("error", () => resolve(-1));
});
const exitCode = await Promise.race([
  exit,
  new Promise((resolve) => setTimeout(() => resolve("timeout"), Math.max(0, deadline - Date.now()))),
]);
if (exitCode === "timeout") {
  console.error("The installer did not finish within five minutes. Run it by hand from the release folder.");
  process.exit(1);
}
if (!fs.existsSync(installedAsar)) {
  console.error("The installer exited without writing app.asar. Run it by hand from the release folder.");
  process.exit(1);
}
if (exitCode !== 0) console.warn(`The installer exited with code ${exitCode}; checking the payload before opening it.`);

// NSIS can expose app.asar before it has finished writing the portable trainer under
// resources/trainer/runtime. Starting the app at that moment makes the first scheduled training
// pass import a half-written stdlib (for example a missing string or zipfile module). Wait for
// the installer to exit and for the runtime's required entry points to settle before reopening.
const runtime = path.join(path.dirname(installedExe), "resources", "trainer", "runtime");
const required = [
  path.join(runtime, "python.exe"),
  path.join(runtime, "Lib", "string", "__init__.py"),
  path.join(runtime, "Lib", "string.py"),
  path.join(runtime, "Lib", "zipfile", "__init__.py"),
  path.join(runtime, "Lib", "zipfile.py"),
  path.join(runtime, "Lib", "site-packages", "torch", "__init__.py"),
];
const runtimeReady = () => {
  const present = required.filter((file) => fs.existsSync(file));
  return present.includes(path.join(runtime, "python.exe"))
    && (present.includes(path.join(runtime, "Lib", "string", "__init__.py")) || present.includes(path.join(runtime, "Lib", "string.py")))
    && (present.includes(path.join(runtime, "Lib", "zipfile", "__init__.py")) || present.includes(path.join(runtime, "Lib", "zipfile.py")))
    && present.includes(path.join(runtime, "Lib", "site-packages", "torch", "__init__.py"));
};

while (Date.now() < deadline && !runtimeReady()) await new Promise((r) => setTimeout(r, 1000));
if (!runtimeReady()) {
  console.error("The app was installed, but the trainer runtime is incomplete. Re-run the installer before using Training.");
  process.exit(1);
}
// Give the filesystem a moment to flush the last files before the app starts its first pass.
await new Promise((r) => setTimeout(r, 1500));

// The payload is in place; reopen the app so the update is immediately usable.
if (fs.existsSync(installedExe)) {
  const app = spawn(installedExe, [], { detached: true, stdio: "ignore" });
  app.unref();
  console.log("Updated and reopened.");
} else {
  console.log("Updated.");
}
// A detached Electron child can keep inherited handles in Node's event loop on Windows. Finish
// the installer command explicitly; the app is already detached and must outlive this process.
process.exit(0);
