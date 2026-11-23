/**
 * Train the app's own 3D prior on this PC, then report what it actually achieved.
 *
 * Usage: node scripts/train-own.mjs [--samples 600] [--epochs 12] [--out electron/model/own-field.bin]
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const trainer = require("../dist-electron/ownTrainer.js");

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? Number(args[index + 1]) : fallback;
};
const samples = arg("--samples", 600);
const epochs = arg("--epochs", 12);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : "electron/model/own-field.bin";

const started = Date.now();
console.log(`Building ${samples} samples from the generator…`);
const profile = trainer.deviceProfile();
console.log(`hardware: ${profile.note}`);
const train = trainer.cachedDataset(samples, 1234, ".cache");
const heldOut = trainer.cachedDataset(240, 7777, ".cache");
console.log(`${train.length} train / ${heldOut.length} held out in ${((Date.now() - started) / 1000).toFixed(1)}s`);

const resume = args.includes("--resume");
const model = (resume ? trainer.loadModel(out) : null) ?? trainer.initModel(trainer.makeRng(7));
if (resume) console.log(model.metrics && model.metrics.epochs ? `resuming from ${model.metrics.epochs} epochs (IoU ${(model.metrics.iou * 100).toFixed(1)}%)` : "no checkpoint found; starting fresh");
const before = trainer.evaluate(model, heldOut);
console.log(`untrained  IoU ${(before.iou * 100).toFixed(1)}%  worst ${(before.worst * 100).toFixed(1)}%  average solid ${before.solid.toFixed(1)}%`);

const trained = trainer.trainModel(model, train, heldOut, { epochs, batch: profile.batch, rate: 0.004, onEpoch: (line) => console.log(line) });
const after = trainer.evaluate(trained, heldOut);
trained.metrics.iou = after.iou;
trainer.saveModel(trained, out);

console.log(`\nfinal IoU ${(after.iou * 100).toFixed(1)}%  worst ${(after.worst * 100).toFixed(1)}%  solid ${after.solid.toFixed(1)}%`);
console.log(`weights: ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
