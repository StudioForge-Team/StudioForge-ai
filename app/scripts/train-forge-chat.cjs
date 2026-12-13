const Module = require("node:module");
const os = require("node:os");

// The trainer normally runs in Electron. This CLI uses the same compiled trainer without
// starting a window or the 3D trainer. Pass files or folders to add local game examples.
const mock = {
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  ipcMain: { handle: () => undefined },
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return mock;
  return load.call(this, request, parent, isMain);
};

async function main() {
  const trainer = require("../dist-electron/forgeChatTraining.js");
  const targets = process.argv.slice(2).filter(Boolean);
  let imported = null;
  if (targets.length) {
    imported = await trainer.importForgeChatFiles(targets);
    if (!imported.ok) {
      console.error(imported.message);
      process.exitCode = 1;
      return;
    }
  }
  const result = trainer.retrainForgeChat();
  console.log(JSON.stringify({
    ok: result.ok,
    imported: imported?.message ?? null,
    message: result.message,
    examples: result.status.examples,
    coding: result.status.coding,
    planning: result.status.planning,
    speech: result.status.speech,
    building: result.status.building,
    files: result.status.files,
    selectedFiles: result.status.selectedFiles,
    contributedFiles: result.status.contributedFiles,
    quality: result.status.quality,
    previousQuality: result.status.previousQuality,
    checks: result.status.checks,
    trainedAt: result.status.trainedAt,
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
