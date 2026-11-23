import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildUninstallPaths } from "../dist-electron/uninstallPlan.js";

const localAppData = path.join("C:", "Users", "Test", "AppData", "Local");
const userData = path.join("C:", "Users", "Test", "AppData", "Roaming", "StudioForge AI");
const localRoot = path.join(localAppData, "StudioForge");
const off = {
  preferences: false,
  chats: false,
  models: false,
  training: false,
  updates: false,
};

test("no selected data means the uninstaller only removes the application", () => {
  assert.deepEqual(
    buildUninstallPaths({ userData, localRoot, localAppData, options: off }),
    [],
  );
});

test("custom selections return only their own allowlisted files", () => {
  const paths = buildUninstallPaths({
    userData,
    localRoot,
    localAppData,
    options: { ...off, preferences: true, chats: true, updates: true },
  });

  assert.deepEqual(paths, [
    path.join(userData, "settings.json"),
    path.join(userData, "contribution.json"),
    path.join(userData, "Local Storage"),
    path.join(userData, "Session Storage"),
    path.join(localAppData, "studioforge-ai-updater"),
    path.join(userData, "updates.log"),
    path.join(userData, ".updaterId"),
  ]);
  assert.equal(paths.some((item) => item === localRoot), false);
  assert.equal(paths.some((item) => item === userData), false);
});

test("all categories are a complete profile reset without the parent app-data folder", () => {
  const paths = buildUninstallPaths({
    userData,
    localRoot,
    localAppData,
    options: {
      preferences: true,
      chats: true,
      models: true,
      training: true,
      updates: true,
    },
  });

  assert.deepEqual(paths, [
    userData,
    localRoot,
    path.join(localAppData, "studioforge-ai-updater"),
  ]);
  assert.equal(paths.includes(localAppData), false);
});
