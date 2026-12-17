const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const realOs = require("node:os");
const Module = require("node:module");

const root = fs.mkdtempSync(path.join(realOs.tmpdir(), "sf-trained-data-sync-"));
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

const VOCAB = Array.from({ length: 606 }, (_, index) => (index === 0 ? "<unk>" : `w${index}`));
const weightCount = expectedSpatialWeightCount(32, true, true);
const weights = Buffer.alloc(weightCount * 4).toString("base64");

function checkpoint(steps, imageIou, valLoss) {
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
    weights,
    meta: { steps, scenes: 12_000, imageIou, textIou: 0.3, valLoss, modelRevision: 3, frame: "legacy" },
  };
}

const sha = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const textBytes = Buffer.from(JSON.stringify(checkpoint(9_000, 0.5, 0.5)));
const fieldBytes = Buffer.from("field-unchanged-bytes");
const versions = [
  { version: "2026.12.16.1", model: Buffer.from(JSON.stringify(checkpoint(20_000, 0.7, 0.25))) },
  { version: "2026.12.16.2", model: Buffer.from(JSON.stringify(checkpoint(12_000, 0.72, 0.24))) },
];
let active = 0;
const requests = { manifest: 0, "own-model.json": 0, "text-model.json": 0, "own-field.bin": 0 };
const files = { "text-model.json": textBytes, "own-field.bin": fieldBytes };

function manifest() {
  const version = versions[active];
  return Buffer.from(JSON.stringify({
    version: version.version,
    publishedAt: new Date().toISOString(),
    files: [
      { name: "own-model.json", sha256: sha(version.model), size: version.model.length },
      { name: "text-model.json", sha256: sha(textBytes), size: textBytes.length },
      { name: "own-field.bin", sha256: sha(fieldBytes), size: fieldBytes.length },
    ],
  }));
}

const server = http.createServer((req, res) => {
  const name = decodeURIComponent(req.url.split("?")[0].replace(/^\//, ""));
  if (name === "manifest.json") {
    requests.manifest += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(manifest());
    return;
  }
  if (Object.prototype.hasOwnProperty.call(requests, name)) {
    requests[name] += 1;
    const value = name === "own-model.json" ? versions[active].model : files[name];
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": value.length });
    res.end(value);
    return;
  }
  res.writeHead(404);
  res.end("missing");
});

after(() => {
  Module._load = originalLoad;
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test("periodic sync installs a better cross-device model and reuses unchanged large files", async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  process.env.STUDIOFORGE_TRAINED_DATA_URL = `http://127.0.0.1:${port}/manifest.json`;

  store.loadInstalledModel();
  const first = await trainedData.syncTrainedData();
  assert.equal(first.status, "updated");
  assert.equal(getActiveModel().meta.steps, 20_000);
  assert.deepEqual(requests, { manifest: 1, "own-model.json": 1, "text-model.json": 1, "own-field.bin": 1 });

  // The next publish has fewer steps because it comes from another device, but a better
  // held-out score. The running app's poll must install it and skip the unchanged 55 MB files.
  active = 1;
  trainedData.startTrainedDataSync(() => {}, { pollMs: 2_000 });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && getActiveModel().meta?.steps !== 12_000) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const state = JSON.parse(fs.readFileSync(path.join(userData, "trained-data", "installed.json"), "utf8"));
  assert.equal(getActiveModel().meta.steps, 12_000);
  assert.equal(getActiveModel().meta.imageIou, 0.72);
  assert.equal(state.version, "2026.12.16.2");
  assert.equal(state.files["own-model.json"].size, versions[1].model.length);
  assert.equal(requests["own-model.json"], 2);
  assert.equal(requests["text-model.json"], 1);
  assert.equal(requests["own-field.bin"], 1);
  assert.ok(requests.manifest >= 2);
});
