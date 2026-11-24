/**
 * In-app training: status, start and cancel, driven from the Models screen.
 *
 * Training runs in a worker thread so the window stays responsive, and the finished weights are
 * written to the user's data directory, which the build pipeline already checks before the copy
 * that ships with the installer.
 */
import path from "node:path";
import { Worker } from "node:worker_threads";
import { app, BrowserWindow, ipcMain } from "electron";
import { deviceProfile, loadOwnField, ownFieldFiles, ownTrainingFile } from "./ownTrainer";

type Options = {
  getWindow: () => BrowserWindow | null;
};

const runtime = `
const { parentPort, workerData } = require("node:worker_threads");
const trainer = require(workerData.module);
const profile = trainer.deviceProfile();
parentPort.postMessage({ type: "device", note: profile.note });
const train = trainer.cachedDataset(workerData.samples, 1234, workerData.cacheDir, (made, total) => parentPort.postMessage({ type: "data", made, total }));
const held = trainer.cachedDataset(240, 7777, workerData.cacheDir);
const model = trainer.initModel(trainer.makeRng(7));
const before = Date.now();
const trained = trainer.trainModel(model, train, held, {
  epochs: workerData.epochs,
  batch: profile.batch,
  rate: 0.004,
  onStep: (info) => parentPort.postMessage({ type: "step", ...info }),
  onEpoch: (line) => parentPort.postMessage({ type: "epoch", line, iou: model.metrics.iou, epoch: model.metrics.epochs, seconds: (Date.now() - before) / 1000 }),
});
const after = trainer.evaluate(trained, held);
trainer.saveModel(trained, workerData.out);
parentPort.postMessage({ type: "done", iou: after.iou, worst: after.worst, worstPrompt: after.worstPrompt, seconds: (Date.now() - before) / 1000 });
`;

let worker: Worker | null = null;

export function registerTrainIpc(options: Options): void {
  ipcMain.handle("train:status", () => {
    const loaded = loadOwnField();
    return {
      running: worker !== null,
      profile: deviceProfile(),
      weights: loaded
        ? { file: loaded.file, iou: loaded.model.metrics?.iou ?? 0, epochs: loaded.model.metrics?.epochs ?? 0 }
        : null,
      candidates: ownFieldFiles(),
      output: ownTrainingFile(),
    };
  });

  ipcMain.handle("train:start", (_event, raw: unknown) => {
    if (worker) return { ok: false, message: "Training is already running." };
    const input = (raw ?? {}) as { samples?: number; epochs?: number };
    const samples = Math.max(200, Math.min(4000, Math.round(Number(input.samples) || 2000)));
    const epochs = Math.max(2, Math.min(40, Math.round(Number(input.epochs) || 16)));
    const window = options.getWindow();
    try {
      worker = new Worker(runtime, {
        eval: true,
        workerData: {
          module: path.join(__dirname, "ownTrainer.js"),
          samples,
          epochs,
          cacheDir: path.join(app.getPath("userData"), "training-cache"),
          out: ownTrainingFile(),
        },
      });
      const send = (message: unknown): void => {
        if (!window || window.isDestroyed()) return;
        window.webContents.send("train:progress", message);
      };
      worker.on("message", send);
      worker.on("error", (error: Error) => send({ type: "error", message: error.message }));
      worker.on("exit", (code) => {
        send({ type: "exit", code });
        worker = null;
      });
      return { ok: true, samples, epochs };
    } catch (error) {
      worker = null;
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle("train:cancel", () => {
    worker?.terminate();
    worker = null;
    return { ok: true };
  });
}
