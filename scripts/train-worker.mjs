/** Runs the trainer in a worker thread so the dashboard's server can stream while it computes. */
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const trainer = require("../dist-electron/ownTrainer.js");
const { samples, epochs, out } = workerData;

const send = (message) => parentPort.postMessage(message);
const profile = trainer.deviceProfile();
send({ type: "device", note: profile.note, label: profile.label });
send({ type: "status", text: `loading ${samples} samples…` });
const started = Date.now();
const cacheDir = path.resolve(".cache");
const train = trainer.cachedDataset(
  samples, 1234, cacheDir,
  (made, total) => send({ type: "data", made, total }),
  (hit) => send({ type: "cache", hit, target: "training set" }),
);
const heldOut = trainer.cachedDataset(
  240, 7777, cacheDir,
  (made, total) => send({ type: "data", made: total + made, total: total + 240 }),
  (hit) => send({ type: "cache", hit, target: "held-out set" }),
);
send({ type: "status", text: `${train.length} train / ${heldOut.length} held out (${((Date.now() - started) / 1000).toFixed(1)}s)` });

const model = trainer.initModel(trainer.makeRng(7));
send({ type: "baseline", iou: trainer.evaluate(model, heldOut).iou });

const before = Date.now();
const trained = trainer.trainModel(model, train, heldOut, {
  epochs,
  batch: profile.batch,
  rate: 0.004,
  onStep: (info) => send({ type: "step", ...info, elapsed: Date.now() - before }),
  onEpoch: (line) => send({
    type: "epoch",
    line,
    epoch: model.metrics.epochs,
    iou: model.metrics.iou,
    loss: model.metrics.loss,
    elapsed: Date.now() - before,
  }),
});

const after = trainer.evaluate(trained, heldOut);
trainer.saveModel(trained, out);
send({
  type: "done",
  iou: after.iou,
  worst: after.worst,
  worstPrompt: after.worstPrompt,
  seconds: (Date.now() - before) / 1000,
  file: out,
});
