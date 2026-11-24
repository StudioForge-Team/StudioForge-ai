/**
 * Puts a shortcut to the hidden trainer launcher in the user's Startup folder, so training resumes
 * by itself after a reboot. Run: node scripts/install-trainer-startup.mjs [--remove]
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

if (process.platform !== "win32") {
  console.error("install-trainer-startup: Windows Startup shortcuts are Windows-only. The packaged trainer is Windows-only too.");
  process.exit(1);
}

const remove = process.argv.includes("--remove");
const target = path.resolve("trainer", "Start Training Hidden.vbs");
const startup = path.join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
const link = path.join(startup, "StudioForge Trainer.lnk");

const script = remove
  ? `Remove-Item -LiteralPath '${link}' -Force -ErrorAction SilentlyContinue`
  : `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${link}');
     $s.TargetPath = 'wscript.exe';
     $s.Arguments = '"${target}"';
     $s.WorkingDirectory = '${path.dirname(target)}';
     $s.Description = 'Keeps StudioForge model training running';
     $s.Save()`;

execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: "inherit" });
console.log(remove ? `Removed ${link}` : `Startup shortcut ready: ${link}`);
