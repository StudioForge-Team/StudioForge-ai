const Module = require("node:module");
const os = require("node:os");

// The trainer normally runs in Electron. This CLI uses the same compiled trainer without
// starting a window or the 3D trainer. It learns from finished chats only; game files are ignored.
const mock = {
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined },
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return mock;
  return load.call(this, request, parent, isMain);
};

async function main() {
  const trainer = require("../dist-electron/forgeChatTraining.js");
  const result = trainer.retrainForgeChat();
  console.log(JSON.stringify({
    ok: result.ok,
    message: result.message,
    examples: result.status.examples,
    coding: result.status.coding,
    planning: result.status.planning,
    speech: result.status.speech,
    building: result.status.building,
    quality: result.status.quality,
    previousQuality: result.status.previousQuality,
    checks: result.status.checks,
    trainedAt: result.status.trainedAt,
    teacherModel: result.status.teacherModel ?? null,
    teacherMode: result.status.teacherMode ?? null,
    teacherLocalReady: result.status.teacherLocalReady ?? false,
    teacherCurated: result.status.teacherCurated ?? 0,
    teacherPending: result.status.teacherPending ?? 0,
    folder: result.status.folder,
  }, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}).finally(() => {
  Module._load = load;
});
