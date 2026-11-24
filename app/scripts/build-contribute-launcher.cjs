const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

if (process.platform !== "win32") {
  console.error("contribute launcher: the Windows .NET launcher is only built in the Windows package.");
  process.exit(1);
}

const root = path.resolve(__dirname, "..");
const windows = process.env.WINDIR || "C:\\Windows";
const candidates = [
  path.join(windows, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
  path.join(windows, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
];
const compiler = candidates.find((file) => fs.existsSync(file));
if (!compiler) {
  console.error("contribute launcher: the .NET Framework C# compiler (csc.exe) was not found.");
  process.exit(1);
}

const source = path.join(root, "scripts", "contribute-launcher.cs");
const output = path.join(root, "build", "StudioForge Contribute.exe");
const icon = path.join(root, "build", "icon.ico");
const args = [
  "/nologo",
  "/target:exe",
  "/optimize+",
  "/platform:anycpu",
  "/out:" + output,
  source,
];
if (fs.existsSync(icon)) args.splice(1, 0, "/win32icon:" + icon);

execFileSync(compiler, args, { stdio: "inherit" });
console.log("contribute launcher:", output);
