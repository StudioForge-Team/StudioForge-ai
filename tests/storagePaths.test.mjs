import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { studioForgeRoot } from "../dist-electron/storagePaths.js";

test("macOS private storage uses Application Support, not AppData", () => {
  const home = path.join(path.sep, "Users", "studioforge");
  const root = studioForgeRoot("darwin", home);
  assert.equal(root, path.join(home, "Library", "Application Support", "StudioForge"));
  assert.doesNotMatch(root, /AppData|LocalAppData|Roaming/i);
});
