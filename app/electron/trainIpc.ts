/**
 * In-app training: status, start and cancel, driven from the Models screen.
 *
 * Training runs in a worker thread so the window stays responsive, and the finished weights are
 * written to the user's data directory, which the build pipeline already checks before the copy
 * that ships with the installer.
 *
 * The same pass also trains the texture AI from its local material teacher and writes a
 * material-model.json checkpoint. That is what lets texture quality improve from the Training
 * card without a rebuild or a cloud service.
 */
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { app, BrowserWindow, ipcMain } from "electron";
import { deviceProfile, loadOwnField, ownFieldFiles, ownTrainingFile } from "./ownTrainer";
import { MATERIAL_MODEL_INFO, setMaterialModelCheckpoint } from "./materialModel";
import { disposeMeshCpu } from "./meshCpuClient";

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
let texture = null;
if (workerData.textureOut) {
  try {
    const textureTrainer = require(workerData.materialModule);
    parentPort.postMessage({ type: "texture", stage: "training", message: "Training the texture AI on this PC…" });
    texture = textureTrainer.trainMaterialModel(workerData.textureOut, (info) =>
      parentPort.postMessage({ type: "texture-epoch", ...info }));
    parentPort.postMessage({ type: "texture-done", ...texture, heldMae: texture.metrics.heldOutMae });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    texture = { error: message };
    parentPort.postMessage({ type: "texture-error", message });
  }
}
parentPort.postMessage({ type: "done", iou: after.iou, worst: after.worst, worstPrompt: after.worstPrompt, seconds: (Date.now() - before) / 1000, texture });
`;

let worker: Worker | null = null;

function textureCheckpointPath(): string {
  return path.join(app.getPath("userData"), "material-model.json");
}

function textureStatus(): {
  trained: boolean;
  bundled: boolean;
  file: string;
  version: number;
  metrics: { trainMae: number; heldOutMae: number; baselineMae: number; unseenPromptMae: number };
  samples: number;
  trainedAt: string;
} {
  const file = textureCheckpointPath();
  const bundled = {
    trained: false,
    bundled: true,
    file,
    version: MATERIAL_MODEL_INFO.version,
    metrics: MATERIAL_MODEL_INFO.metrics,
    samples: MATERIAL_MODEL_INFO.samples,
    trainedAt: "",
  };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      trained?: unknown;
      version?: unknown;
      architecture?: unknown;
      metrics?: { trainMae?: unknown; heldOutMae?: unknown; baselineMae?: unknown; unseenPromptMae?: unknown };
      samples?: unknown;
      trainedAt?: unknown;
    };
    if (parsed.trained !== true || !parsed.metrics) return bundled;
    // Only report a checkpoint the runtime can actually load. An older-architecture file left in
    // the profile is ignored by materialModel, so the card must keep showing the bundled model.
    if (parsed.architecture !== MATERIAL_MODEL_INFO.architecture) return bundled;
    if (Number(parsed.version) !== MATERIAL_MODEL_INFO.version) return bundled;
    return {
      trained: true,
      bundled: false,
      file,
      version: MATERIAL_MODEL_INFO.version,
      metrics: {
        trainMae: Number(parsed.metrics.trainMae) || 0,
        heldOutMae: Number(parsed.metrics.heldOutMae) || 0,
        baselineMae: Number(parsed.metrics.baselineMae) || 0,
        unseenPromptMae: Number(parsed.metrics.unseenPromptMae) || 0,
      },
      samples: Number(parsed.samples) || 0,
      trainedAt: typeof parsed.trainedAt === "string" ? parsed.trainedAt : "",
    };
  } catch {
    return bundled;
  }
}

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
      texture: textureStatus(),
      textureOutput: textureCheckpointPath(),
    };
  });

  ipcMain.handle("train:start", (_event, raw: unknown) => {
    if (worker) return { ok: false, message: "Training is already running." };
    const input = (raw ?? {}) as { samples?: number; epochs?: number };
    const samples = Math.max(200, Math.min(4000, Math.round(Number(input.samples) || 2000)));
    const epochs = Math.max(2, Math.min(40, Math.round(Number(input.epochs) || 16)));
    const window = options.getWindow();
    const textureOut = textureCheckpointPath();
    try {
      worker = new Worker(runtime, {
        eval: true,
        workerData: {
          module: path.join(__dirname, "ownTrainer.js"),
          materialModule: path.join(__dirname, "train-material-model.cjs"),
          samples,
          epochs,
          cacheDir: path.join(app.getPath("userData"), "training-cache"),
          out: ownTrainingFile(),
          textureOut,
        },
      });
      const send = (message: unknown): void => {
        if (!window || window.isDestroyed()) return;
        window.webContents.send("train:progress", message);
      };
      worker.on("message", (message: unknown) => {
        send(message);
        const update = message as { type?: unknown; texture?: unknown } | null;
        if (update?.type === "done" && update.texture && !(update.texture as { error?: unknown }).error) {
          // The shape pass has finished; point the current process and the next mesh worker at
          // the texture checkpoint the same training pass just wrote.
          setMaterialModelCheckpoint(textureOut);
          process.env.SF_MATERIAL_MODEL = textureOut;
          disposeMeshCpu();
        }
      });
      worker.on("error", (error: Error) => send({ type: "error", message: error.message }));
      worker.on("exit", (code) => {
        send({ type: "exit", code });
        worker = null;
      });
      return { ok: true, samples, epochs, texture: true };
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
