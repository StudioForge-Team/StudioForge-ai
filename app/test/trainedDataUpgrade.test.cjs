const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const realOs = require("node:os");
const Module = require("node:module");

const root = fs.mkdtempSync(path.join(realOs.tmpdir(), "sf-trained-data-upgrade-"));
const userData = path.join(root, "userData");
const localAppData = path.join(root, "local");
const home = path.join(root, "home");
fs.mkdirSync(path.join(userData, "own-model"), { recursive: true });
fs.mkdirSync(localAppData, { recursive: true });
fs.mkdirSync(home, { recursive: true });
process.env.LOCALAPPDATA = localAppData;

// trainedData and modelStore use Electron only for app.getPath("userData").
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return { app: { getPath: (name) => (name === "userData" ? userData : root) } };
  if (request === "node:os") return { ...realOs, homedir: () => home };
  return originalLoad.call(this, request, parent, isMain);
};

const dist = path.join(__dirname, "..", "dist-electron");
const { expectedSpatialWeightCount } = require(path.join(dist, "modelFile.js"));
const store = require(path.join(dist, "modelStore.js"));
const { getActiveModel } = require(path.join(dist, "ownVoxelModel.js"));
const trainedData = require(path.join(dist, "trainedData.js"));

store.loadInstalledModel();

const VOCAB = Array.from({ length: 606 }, (_, index) => (index === 0 ? "<unk>" : `w${index}`));
const weightCount = expectedSpatialWeightCount(32, true, true);
const weights = Buffer.alloc(weightCount * 4).toString("base64");

function checkpoint(steps, imageIou, valLoss, weightBytes = weights) {
  return {
    trained: true,
    version: 7,
    arch: "spatial-unet",
    grid: 32,
    colourGrid: 16,
    hidden: 256,
    embed: 64,
    weightCount,
    subwords: 512,
    image: { size: 32, channels: 3 },
    heads: [{ style: "smooth", grid: 32, colourGrid: 16 }],
    vocab: VOCAB,
    texturePrior: true,
    textVolume: true,
    textCoarse: true,
    weights: weightBytes,
    meta: { steps, scenes: 12_000, imageIou, textIou: 0.3, valLoss, modelRevision: 3, frame: "legacy" },
  };
}

const sha = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const bytesOf = (model) => Buffer.from(JSON.stringify(model));
const textBytes = bytesOf(checkpoint(9_000, 0.5, 0.5));
const fieldBytes = Buffer.from("field-unchanged-bytes");
const textOld = bytesOf(checkpoint(8_000, 0.4, 0.6));
const fieldOld = Buffer.from("field-older-bytes");

const modelA = bytesOf(checkpoint(20_000, 0.7, 0.25));
const modelB = bytesOf(checkpoint(12_000, 0.72, 0.24));
const modelC = bytesOf(checkpoint(12_000, 0.72, 0.24, Buffer.alloc(weightCount * 4, 9).toString("base64")));
const modelD = bytesOf(checkpoint(14_000, 0.74, 0.22));
const modelOld = bytesOf(checkpoint(19_000, 0.76, 0.2));

function bundleFor(version, model, options = {}) {
  const text = options.text ?? textBytes;
  const field = options.field ?? fieldBytes;
  return {
    manifest: Buffer.from(JSON.stringify({
      version,
      publishedAt: options.publishedAt ?? new Date().toISOString(),
      files: [
        { name: "own-model.json", sha256: sha(model), size: model.length },
        { name: "text-model.json", sha256: sha(text), size: text.length },
        { name: "own-field.bin", sha256: sha(field), size: field.length },
      ],
    })),
    files: { "own-model.json": model, "text-model.json": text, "own-field.bin": field },
  };
}

let releaseMode = "ok";
let releaseFiles = null;
let rawFiles = null;
let counts = {};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const parts = url.pathname.split("/").filter(Boolean);
  const prefix = parts[0];
  const name = decodeURIComponent(parts.slice(1).join("/"));
  const key = `${prefix}/${name}`;
  counts[key] = (counts[key] ?? 0) + 1;
  if (prefix === "release" && releaseMode === "fail") {
    res.writeHead(503, { "content-type": "text/plain" });
    res.end("release endpoint down");
    return;
  }
  const bundle = prefix === "release" ? releaseFiles : rawFiles;
  const body = bundle ? (name === "manifest.json" ? bundle.manifest : bundle.files[name]) : null;
  if (!body) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("missing");
    return;
  }
  res.writeHead(200, {
    "content-type": name.endsWith(".json") ? "application/json" : "application/octet-stream",
    "content-length": body.length,
  });
  res.end(body);
});

const textPath = path.join(userData, "trained-data", "text-model.json");
const fieldPath = path.join(userData, "own-field.bin");
const statePath = path.join(userData, "trained-data", "installed.json");
const readState = () => JSON.parse(fs.readFileSync(statePath, "utf8"));

after(() => {
  Module._load = originalLoad;
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test("installs a published model and reuses a large file only when its bytes still match", async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  process.env.STUDIOFORGE_TRAINED_DATA_URL = `http://127.0.0.1:${port}/release/manifest.json http://127.0.0.1:${port}/main/manifest.json`;

  releaseFiles = bundleFor("2026.12.16.1", modelA);
  rawFiles = null;
  counts = {};
  const first = await trainedData.syncTrainedData();
  assert.equal(first.status, "updated");
  assert.equal(first.changed, true);
  assert.equal(getActiveModel().meta.steps, 20_000);
  assert.equal(getActiveModel().meta.imageIou, 0.7);
  assert.deepEqual(counts, {
    "release/manifest.json": 1,
    "release/own-model.json": 1,
    "release/text-model.json": 1,
    "release/own-field.bin": 1,
  });
  assert.equal(readState().version, "2026.12.16.1");
  assert.equal(typeof readState().publishedAt, "string");

  // Same text bytes in the manifest, but the local copy was damaged without changing its size.
  // The old size-only check kept the damaged file; the hash check downloads it again.
  fs.writeFileSync(textPath, Buffer.alloc(textBytes.length, 0x20));
  releaseFiles = bundleFor("2026.12.16.2", modelB);
  rawFiles = null;
  counts = {};
  const second = await trainedData.syncTrainedData();
  assert.equal(second.status, "updated");
  assert.equal(second.changed, true);
  assert.equal(second.version, "2026.12.16.2");
  assert.equal(getActiveModel().meta.steps, 12_000);
  assert.equal(getActiveModel().meta.imageIou, 0.72);
  assert.equal(counts["release/text-model.json"], 1);
  assert.equal(counts["release/own-field.bin"] ?? 0, 0);
  assert.equal(fs.readFileSync(textPath).equals(textBytes), true);
  assert.equal(fs.readFileSync(fieldPath).equals(fieldBytes), true);
});

test("a same-version check repairs a shared file with the wrong size", async () => {
  releaseFiles = bundleFor("2026.12.16.2", modelB);
  rawFiles = null;
  counts = {};
  const current = await trainedData.syncTrainedData();
  assert.equal(current.status, "current");
  assert.equal(current.changed, false);
  assert.equal(counts["release/own-model.json"] ?? 0, 0);
  assert.equal(counts["release/text-model.json"] ?? 0, 0);

  fs.writeFileSync(textPath, textBytes.subarray(0, 100));
  counts = {};
  const repaired = await trainedData.syncTrainedData();
  assert.equal(repaired.status, "updated");
  assert.equal(repaired.changed, true);
  assert.equal(repaired.version, "2026.12.16.2");
  assert.equal(counts["release/own-model.json"], 1);
  assert.equal(counts["release/text-model.json"], 1);
  assert.equal(counts["release/own-field.bin"] ?? 0, 0);
  assert.equal(fs.readFileSync(textPath).equals(textBytes), true);
  assert.equal(getActiveModel().meta.steps, 12_000);
});

test("a newer manifest that is not an upgrade is recorded without changing the model", async () => {
  releaseFiles = bundleFor("2026.12.16.3", modelC);
  rawFiles = null;
  counts = {};
  const result = await trainedData.syncTrainedData();
  assert.equal(result.status, "updated");
  assert.equal(result.changed, false);
  assert.equal(result.version, "2026.12.16.3");
  assert.match(String(result.message), /not an upgrade/i);
  assert.equal(getActiveModel().meta.steps, 12_000);
  assert.equal(getActiveModel().meta.imageIou, 0.72);
  assert.equal(counts["release/own-model.json"], 1);
  assert.equal(counts["release/text-model.json"] ?? 0, 0);
  assert.equal(counts["release/own-field.bin"] ?? 0, 0);
  const state = readState();
  assert.equal(state.version, "2026.12.16.3");
  assert.equal(state.files["own-model.json"].sha256, sha(modelC));
});

test("an older fallback manifest is skipped, while a newer fallback still installs", async () => {
  const textBefore = fs.readFileSync(textPath);
  const fieldBefore = fs.readFileSync(fieldPath);

  releaseMode = "fail";
  rawFiles = bundleFor("2026.12.15.9", modelOld, { text: textOld, field: fieldOld });
  counts = {};
  const skipped = await trainedData.syncTrainedData();
  assert.equal(skipped.status, "offline");
  assert.equal(skipped.changed, false);
  assert.equal(skipped.version, "2026.12.16.3");
  assert.match(String(skipped.message), /older than installed/i);
  assert.equal(counts["main/manifest.json"], 1);
  assert.equal(counts["main/own-model.json"] ?? 0, 0);
  assert.equal(fs.readFileSync(textPath).equals(textBefore), true);
  assert.equal(fs.readFileSync(fieldPath).equals(fieldBefore), true);
  assert.equal(getActiveModel().meta.steps, 12_000);
  assert.equal(readState().version, "2026.12.16.3");

  // The live release can be down without blocking a genuinely newer raw manifest.
  rawFiles = bundleFor("2026.12.17.1", modelD);
  counts = {};
  const upgraded = await trainedData.syncTrainedData();
  assert.equal(upgraded.status, "updated");
  assert.equal(upgraded.changed, true);
  assert.equal(upgraded.version, "2026.12.17.1");
  assert.equal(getActiveModel().meta.steps, 14_000);
  assert.equal(getActiveModel().meta.imageIou, 0.74);
  assert.equal(counts["main/own-model.json"], 1);
  assert.equal(counts["main/text-model.json"] ?? 0, 0);
  assert.equal(counts["main/own-field.bin"] ?? 0, 0);
  assert.equal(readState().version, "2026.12.17.1");
});

test("an interrupted download folder is cleaned after an hour, a fresh one is kept", async () => {
  releaseMode = "ok";
  releaseFiles = bundleFor("2026.12.17.1", modelD);
  rawFiles = null;
  const stale = path.join(userData, "trained-data", ".download-111-1");
  const fresh = path.join(userData, "trained-data", ".download-222-2");
  fs.mkdirSync(stale, { recursive: true });
  fs.mkdirSync(fresh, { recursive: true });
  fs.writeFileSync(path.join(stale, "own-model.json"), "partial");
  const past = new Date(Date.now() - 2 * 60 * 60_000);
  fs.utimesSync(stale, past, past);

  counts = {};
  const result = await trainedData.syncTrainedData();
  assert.equal(result.status, "current");
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(fresh), true);
});

test("a bundled-active install with no installed copy returns current on the next check", async () => {
  store.useAutoModel();
  for (const file of [path.join(userData, "own-model", "model.json"), statePath, textPath, fieldPath]) {
    fs.rmSync(file, { force: true });
  }
  store.loadInstalledModel();
  releaseMode = "ok";
  releaseFiles = bundleFor("2026.12.19.1", modelA);
  rawFiles = null;
  counts = {};
  const first = await trainedData.syncTrainedData();
  assert.equal(first.status, "updated");
  assert.equal(first.changed, true);
  assert.equal(getActiveModel().meta.steps, 20_000);
  const installedMirror = path.join(userData, "own-model", "model.json");
  assert.equal(fs.existsSync(installedMirror), true);

  // A bundled-active or built-in-pinned install has no mirror in userData. The same manifest must
  // still be reported as current, not downloaded and rejected again on every poll.
  fs.rmSync(installedMirror);
  counts = {};
  const second = await trainedData.syncTrainedData();
  assert.equal(second.status, "current");
  assert.equal(second.changed, false);
  assert.equal(second.version, "2026.12.19.1");
  assert.equal(counts["release/manifest.json"], 1);
  assert.equal(counts["release/own-model.json"] ?? 0, 0);
  assert.equal(counts["release/text-model.json"] ?? 0, 0);
  assert.equal(counts["release/own-field.bin"] ?? 0, 0);
});

test("sync retry delays back off to the poll interval", () => {
  assert.equal(trainedData.syncRetryDelayMs(1, 300_000), 15_000);
  assert.equal(trainedData.syncRetryDelayMs(2, 300_000), 30_000);
  assert.equal(trainedData.syncRetryDelayMs(3, 300_000), 60_000);
  assert.equal(trainedData.syncRetryDelayMs(4, 300_000), 120_000);
  assert.equal(trainedData.syncRetryDelayMs(5, 300_000), 240_000);
  assert.equal(trainedData.syncRetryDelayMs(6, 300_000), 300_000);
  assert.equal(trainedData.syncRetryDelayMs(99, 300_000), 300_000);
  assert.equal(trainedData.syncRetryDelayMs(0, 300_000), 15_000);
  assert.equal(trainedData.syncRetryDelayMs(1, 5_000), 5_000);
});

test("a manifest is older only when its version or publish time is older", () => {
  const older = trainedData.isOlderPublishedManifest;
  assert.equal(older(null, { version: "2026.12.16.1" }), false);
  assert.equal(older({ version: "2026.12.16.2" }, { version: "2026.12.16.1" }), true);
  assert.equal(older({ version: "2026.12.16.2" }, { version: "2026.12.16.2" }), false);
  assert.equal(older({ version: "2026.12.16.2" }, { version: "2026.12.17.1" }), false);
  assert.equal(older({ version: "2026.12.16.10" }, { version: "2026.12.16.9" }), true);
  assert.equal(older({ version: "2026.12.31.1" }, { version: "not-a-version" }), false);
  assert.equal(older(
    { version: "2026.12.16.2", publishedAt: "2026-12-20T00:00:00.000Z" },
    { version: "2026.12.16.2", publishedAt: "2026-12-19T00:00:00.000Z" },
  ), true);
  assert.equal(older(
    { version: "2026.12.16.2", publishedAt: "2026-12-20T00:00:00.000Z" },
    { version: "2026.12.16.2", publishedAt: "2026-12-20T00:00:00.000Z" },
  ), false);
  assert.equal(older(
    { version: "local-2", publishedAt: "2026-12-20T00:00:00.000Z" },
    { version: "local-1", publishedAt: "2026-12-19T00:00:00.000Z" },
  ), true);
  assert.equal(older(
    { version: "local-2", publishedAt: "2026-12-20T00:00:00.000Z" },
    { version: "local-3", publishedAt: "2026-12-21T00:00:00.000Z" },
  ), false);
});
