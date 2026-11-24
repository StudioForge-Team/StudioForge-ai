import assert from "node:assert/strict";
import test from "node:test";
import { seedBundledTrainerAssets } from "../dist-electron/bundledAssets.js";
import { studioLaunch } from "../dist-electron/roblox.js";
import { portableTrainerPython } from "../dist-electron/trainerRuntime.js";

test("macOS launches StudioMCP directly while Windows goes through cmd.exe", () => {
  const macLauncher = "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP";
  assert.deepEqual(studioLaunch("darwin", macLauncher), { command: macLauncher, args: [] });
  // The fallback is the documented app-bundle path, never a Windows .bat wrapper.
  assert.deepEqual(studioLaunch("darwin", null), { command: macLauncher, args: [] });
  assert.deepEqual(studioLaunch("win32", "C:\\Users\\player\\AppData\\Local\\Roblox\\mcp.bat"), {
    command: "cmd.exe",
    args: ["/c", "C:\\Users\\player\\AppData\\Local\\Roblox\\mcp.bat"],
  });
});

test("the Windows-only trainer runtime is never selected on macOS or Linux", () => {
  assert.equal(portableTrainerPython("darwin"), null);
  assert.equal(portableTrainerPython("linux"), null);
});

test("the bundled trainer seed is a no-op outside Windows", () => {
  assert.deepEqual(seedBundledTrainerAssets("darwin"), {
    copied: [],
    alreadyPresent: [],
    missing: [],
  });
});
