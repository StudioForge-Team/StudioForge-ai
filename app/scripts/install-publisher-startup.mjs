/**
 * Installs the automatic trained-model publisher in the user's Startup folder so it runs at login
 * without a console window. Run: node scripts/install-publisher-startup.mjs [--remove]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.error("install-publisher-startup: Windows Startup shortcuts are Windows-only. On macOS, use launchd or run the watcher in the foreground.");
  process.exit(1);
}

const remove = process.argv.includes("--remove");
const scripts = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scripts, "..");
const local = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE ?? "", "AppData", "Local");
const startup = path.join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
const state = path.join(local, "StudioForge");
const launcher = path.join(state, "auto-publish-watch.vbs");
const link = path.join(startup, "StudioForge Model Publisher.lnk");
const watcher = path.join(scripts, "auto-publish-trained-data.mjs");

const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
if (remove) {
  try { fs.rmSync(link, { force: true }); } catch { /* Missing is already removed. */ }
  try { fs.rmSync(launcher, { force: true }); } catch { /* Same. */ }
  execFileSync("powershell", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
    `Remove-Item -LiteralPath ${psQuote(link)} -Force -ErrorAction SilentlyContinue`,
  ], { stdio: "inherit" });
  console.log(`Removed ${link}`);
} else {
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(startup, { recursive: true });
  const command = `"${process.execPath}" "${watcher}"`;
  const vbs = [
    "Set shell = CreateObject(\"WScript.Shell\")",
    `shell.Run "${command.replace(/"/g, '""')}", 0, False`,
    "",
  ].join("\r\n");
  fs.writeFileSync(launcher, vbs, "utf8");
  const script = [
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(link)})`,
    "$s.TargetPath = 'wscript.exe'",
    `$s.Arguments = '"' + ${psQuote(launcher)} + '"'`,
    `$s.WorkingDirectory = ${psQuote(root)}`,
    "$s.Description = 'Publishes improved StudioForge models automatically'",
    "$s.Save()",
  ].join(";\r\n");
  execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: "inherit" });
  console.log(`Startup shortcut ready: ${link}`);
  console.log(`Launcher: ${launcher}`);
}
