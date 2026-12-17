const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const realOs = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const root = fs.mkdtempSync(path.join(realOs.tmpdir(), "sf-model-store-"));
const userData = path.join(root, "userData");
const localAppData = path.join(root, "local");
const trainerDir = path.join(localAppData, "StudioForge", "trainer");
const importsDir = path.join(localAppData, "StudioForge", "imports");
const downloadsDir = path.join(root, "Downloads");
const installedFile = path.join(userData, "own-model", "model.json");
const exportFile = path.join(trainerDir, "own-model.json");
const selectionFile = path.join(userData, "own-model", "selection.json");

fs.mkdirSync(path.join(userData, "own-model"), { recursive: true });
fs.mkdirSync(trainerDir, { recursive: true });
fs.mkdirSync(importsDir, { recursive: true });
fs.mkdirSync(downloadsDir, { recursive: true });
process.env.LOCALAPPDATA = localAppData;

// modelStore uses Electron only for app.getPath("userData"); Downloads must stay in this
// temporary home so a test can never move the owner's real files.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return { app: { getPath: () => userData } };
  if (request === "node:os") return { ...realOs, homedir: () => root };
  return originalLoad.call(this, request, parent, isMain);
};

const dist = path.join(__dirname, "..", "dist-electron");
const store = require(path.join(dist, "modelStore.js"));
const { getActiveModel } = require(path.join(dist, "ownVoxelModel.js"));
const { expectedSpatialWeightCount } = require(path.join(dist, "modelFile.js"));
const { SPATIAL_UNET } = require(path.join(dist, "ownUnetWeights.js"));

const VOCAB = Array.from({ length: 606 }, (_, index) => (index === 0 ? "<unk>" : `w${index}`));
const WEIGHTS = new Map();
function weightsFor(count) {
  if (!WEIGHTS.has(count)) WEIGHTS.set(count, Buffer.alloc(count * 4).toString("base64"));
  return WEIGHTS.get(count);
}

function checkpoint({ grid = 32, steps = 1_000, scenes = 12_000, imageIou = 0.6, textIou = 0.25, valLoss = 0.3, name, textFeat = false, modelRevision = 3 } = {}) {
  const colourGrid = grid === 64 ? 32 : 16;
  const textVolume = grid === 64;
  const weightCount = expectedSpatialWeightCount(grid, textVolume, true, textFeat);
  return {
    trained: true,
    version: textFeat ? 8 : 7,
    arch: "spatial-unet",
    grid,
    colourGrid,
    hidden: 256,
    embed: 64,
    weightCount,
    subwords: 512,
    image: { size: grid, channels: 3 },
    heads: [{ style: "smooth", grid, colourGrid }],
    vocab: VOCAB,
    textVolume,
    textCoarse: true,
    ...(textFeat ? { textFeat: true } : {}),
    weights: weightsFor(weightCount),
    meta: {
      steps,
      scenes,
      imageIou,
      textIou,
      valLoss,
      modelRevision,
      trainedAt: "2026-12-01T00:00:00.000Z",
      ...(name ? { name } : {}),
    },
  };
}

let writeClock = Date.now() + 60_000;
function write(file, model) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(model));
  // Monotonic future mtimes keep "newer than installed" deterministic across tests.
  writeClock += 1_000;
  const future = new Date(writeClock);
  fs.utimesSync(file, future, future);
}

function legacyTs(model) {
  return `export const OWN_VOXEL_MODEL = {
  trained: true,
  version: 7,
  arch: "spatial-unet",
  grid: 32,
  colourGrid: 16,
  hidden: 256,
  embed: 64,
  weightCount: ${model.weightCount},
  subwords: 512,
  image: { size: 32, channels: 3 },
  vocab: ${JSON.stringify(model.vocab)},
  textVolume: false,
  textCoarse: true,
  weights: "${model.weights}",
  meta: { steps: ${model.meta.steps}, scenes: ${model.meta.scenes}, imageIou: ${model.meta.imageIou}, textIou: ${model.meta.textIou}, valLoss: ${model.meta.valLoss}, modelRevision: 3 },
};
`;
}

function clearFolder(dir) {
  for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true, recursive: true });
}

function reset() {
  fs.rmSync(installedFile, { force: true, recursive: true });
  fs.rmSync(selectionFile, { force: true });
  fs.rmSync(exportFile, { force: true });
  clearFolder(importsDir);
  clearFolder(downloadsDir);
  store.loadInstalledModel();
}

const library = () => checkpoint({ steps: 32_204, scenes: 11_355, imageIou: 0.6376, valLoss: 0.3624 });

after(() => {
  Module._load = originalLoad;
  fs.rmSync(root, { recursive: true, force: true });
});

test("the exact spatial layouts are the ones the inference implements", () => {
  assert.equal(expectedSpatialWeightCount(32, false, true), 1_077_237);
  assert.equal(expectedSpatialWeightCount(64, true, true), 3_116_565);
  assert.equal(SPATIAL_UNET.weightCount, expectedSpatialWeightCount(64, true, true));
});

test("a 24³ or mismatched checkpoint is rejected before it can be installed", () => {
  reset();
  const small = { ...checkpoint(), grid: 24, colourGrid: 12, image: { size: 24, channels: 3 }, heads: [{ style: "smooth", grid: 24, colourGrid: 12 }] };
  assert.throws(() => store.importModelText(JSON.stringify(small), "bad-grid"), /not a supported/);

  const mismatch = { ...checkpoint(), grid: 64, colourGrid: 32, image: { size: 64, channels: 3 }, heads: [{ style: "smooth", grid: 64, colourGrid: 32 }], textVolume: true };
  assert.throws(() => store.importModelText(JSON.stringify(mismatch), "bad-weights"), /not a supported/);
  assert.equal(getActiveModel().grid, 64, "the rejected file did not replace the active model");
});

test("a fresh install uses the built-in model without creating an installed copy", () => {
  reset();
  const status = store.modelStatus();
  assert.equal(status.grid, 64);
  assert.equal(status.hasInstalledCopy, false);
  assert.equal(fs.existsSync(installedFile), false);
});

test("the header rejects a checkpoint the full loader cannot run", () => {
  reset();
  const badHidden = checkpoint({ steps: 70_000, name: "Bad hidden" });
  badHidden.hidden = 128;
  write(path.join(importsDir, "bad-hidden.json"), badHidden);
  const badVocab = checkpoint({ steps: 71_000, name: "Bad vocab" });
  badVocab.vocab = VOCAB.slice(0, 605);
  write(path.join(importsDir, "bad-vocab.json"), badVocab);
  const badSubwords = checkpoint({ steps: 72_000, name: "Bad subwords" });
  badSubwords.subwords = 0;
  write(path.join(importsDir, "bad-subwords.json"), badSubwords);

  const models = store.listModels().models;
  assert.equal(models.every((model) => model.name === "Forge 3D"), true);
  assert.equal(models.some((model) => model.steps === 70_000), false);
  assert.equal(models.some((model) => model.steps === 71_000), false);
  assert.equal(models.some((model) => model.steps === 72_000), false);
  assert.equal(store.adoptDownloadedModel(), null);
  assert.equal(getActiveModel().grid, 64);
});

test("a spatial payload with one extra float is rejected before install", () => {
  reset();
  const extra = checkpoint();
  extra.weights = weightsFor(1_077_238);
  assert.throws(() => store.importModelText(JSON.stringify(extra), "extra-float"), /expected exactly/);
  assert.equal(getActiveModel().grid, 64);
});

test("a model downloaded before launch is selected at startup", () => {
  reset();
  write(path.join(downloadsDir, "own-model.json"), checkpoint({ steps: 50_000, valLoss: 0.29 }));
  store.loadInstalledModel();
  assert.equal(getActiveModel().grid, 32);
  assert.equal(store.modelStatus().steps, 50_000);
});

test("a 32³ Forge 3D checkpoint is installed and loaded first-class", () => {
  reset();
  write(installedFile, library());
  store.loadInstalledModel();

  const status = store.modelStatus();
  assert.equal(status.grid, 32);
  assert.equal(status.name, "Forge 3D");
  assert.equal(status.steps, 32_204);
  assert.equal(getActiveModel().grid, 32);

  const listing = store.listModels();
  const entry = listing.models.find((model) => model.grid === 32);
  assert.ok(entry, "the 32³ checkpoint is listed");
  assert.equal(entry.active, true);
  assert.equal(listing.activeId, entry.id);
});

test("listed checkpoints report the 32³ and 64³ layouts and revisions", () => {
  reset();
  write(exportFile, library());
  store.loadInstalledModel();

  const listing = store.listModels();
  const bundled = listing.models.find((model) => model.id === "bundled");
  const trainer = listing.models.find((model) => model.id === "trainer");
  assert.ok(bundled, "the bundled 64³ model is listed");
  assert.ok(trainer, "the 32³ training export is listed");
  assert.equal(listing.models.every((model) => model.name === "Forge 3D"), true);
  assert.equal(bundled.grid, 64);
  assert.equal(bundled.modelRevision, 4);
  assert.equal(trainer.grid, 32);
  assert.equal(trainer.modelRevision, 3);
  assert.ok(listing.activeId);
});

test("Settings can switch between 32³ and 64³ Forge 3D models, and the choice survives a restart", () => {
  reset();
  write(exportFile, library());
  store.loadInstalledModel();

  const listing = store.listModels();
  const high = store.selectModel("bundled");
  assert.equal(high.grid, 64);
  assert.equal(high.mode, "pinned");
  assert.equal(high.selectionId, "bundled");
  assert.equal(fs.existsSync(installedFile), true, "the installed library copy is preserved");
  assert.equal(JSON.parse(fs.readFileSync(installedFile, "utf8")).grid, 32);
  store.loadInstalledModel();
  assert.equal(getActiveModel().grid, 64, "the pinned 64³ choice is restored");

  const low = store.selectModel("trainer");
  assert.equal(low.grid, 32);
  assert.equal(low.mode, "pinned");
  assert.equal(low.selectionId, "trainer");
  store.loadInstalledModel();
  assert.equal(getActiveModel().grid, 32, "the pinned 32³ choice is restored");
});

test("a pinned model is not replaced by an automatic import", () => {
  reset();
  write(exportFile, library());
  store.selectModel("bundled");

  write(exportFile, checkpoint({ steps: 40_000, valLoss: 0.29 }));
  const adopted = store.adoptTrainerModel();
  assert.equal(adopted, null);
  assert.equal(getActiveModel().grid, 64, "pinning high-detail keeps it active");
});

test("automatic mode adopts a newer export and rejects a worse one", () => {
  reset();
  write(exportFile, checkpoint({ steps: 40_000, valLoss: 0.29 }));
  const automatic = store.useAutoModel();
  assert.equal(automatic.mode, "auto");
  assert.equal(getActiveModel().grid, 32);

  write(exportFile, checkpoint({ steps: 42_000, valLoss: 1.5 }));
  assert.equal(store.adoptTrainerModel(), null);
  assert.equal(store.modelStatus().steps, 40_000, "a worse validation loss is not installed");

  write(exportFile, checkpoint({ steps: 44_000, valLoss: 0.28 }));
  const upgraded = store.adoptTrainerModel();
  assert.ok(upgraded);
  assert.equal(upgraded.steps, 44_000);
  assert.equal(upgraded.mode, "auto");
});

test("a manually imported 32³ file installs as Forge 3D, pins and survives a restart", () => {
  reset();
  const file = path.join(importsDir, "library-32.json");
  write(file, checkpoint({ steps: 50_000, name: "My library" }));

  const status = store.importModelFile(file);
  assert.equal(status.grid, 32);
  assert.equal(status.name, "Forge 3D", "an imported file cannot rename the local model");
  assert.equal(status.mode, "pinned");
  assert.equal(status.selectionId, "installed");
  store.loadInstalledModel();
  assert.equal(getActiveModel().grid, 32);
});

test("a pinned export cannot replace the installed checkpoint with a worse run on restart", () => {
  reset();
  write(exportFile, library());
  store.selectModel("trainer");
  assert.equal(store.modelStatus().steps, 32_204);

  write(exportFile, checkpoint({ steps: 40_000, valLoss: 2 }));
  store.loadInstalledModel();
  assert.equal(store.modelStatus().steps, 32_204, "the worse pinned export was not adopted on restart");
  assert.equal(getActiveModel().grid, 32);
});

test("removing the installed copy falls back to the built-in Forge 3D model", () => {
  reset();
  write(installedFile, library());
  store.loadInstalledModel();
  assert.equal(getActiveModel().grid, 32);

  const status = store.removeInstalledModel();
  assert.equal(status.grid, 64);
  assert.equal(status.selectionId, "bundled");
  assert.equal(fs.existsSync(installedFile), false);
  store.loadInstalledModel();
  assert.equal(getActiveModel().grid, 64);
});

test("a newer download replaces an older staged file with the same name", () => {
  reset();
  const staged = path.join(importsDir, "own-model.json");
  write(staged, checkpoint({ steps: 1_000, imageIou: 0.2 }));
  write(path.join(downloadsDir, "own-model.json"), checkpoint({ steps: 40_000, imageIou: 0.5 }));

  const status = store.adoptDownloadedModel();
  assert.ok(status, "the newer download was installed");
  assert.equal(status.steps, 40_000);
  assert.equal(getActiveModel().meta.steps, 40_000);
  assert.equal(JSON.parse(fs.readFileSync(staged, "utf8")).meta.steps, 40_000, "the staged file was replaced");
  assert.equal(fs.existsSync(path.join(downloadsDir, "own-model.json")), false, "the download was moved, not copied");
});

test("a locked installed copy stays on disk while the built-in model is active", () => {
  reset();
  store.importModelText(JSON.stringify(library()), "install");
  assert.equal(store.modelStatus().grid, 32);

  const realRm = fs.rmSync;
  fs.rmSync = (file, options) => {
    if (path.resolve(String(file)) === path.resolve(installedFile)) throw new Error("EBUSY: locked");
    return realRm(file, options);
  };
  try {
    store.removeInstalledModel();
  } finally {
    fs.rmSync = realRm;
  }
  assert.equal(store.modelStatus().grid, 64, "the built-in model is active immediately");
  assert.equal(store.modelStatus().selectionId, "bundled");
  assert.equal(store.modelStatus().hasInstalledCopy, true, "the locked copy is still reported");
  assert.equal(fs.existsSync(installedFile), true, "the locked file was not deleted");
  store.loadInstalledModel();
  assert.equal(store.modelStatus().grid, 64, "a restart does not resurrect the locked installed copy");
});

test("a legacy TypeScript spatial export is discovered and installed", () => {
  reset();
  const legacy = checkpoint({ steps: 50_000, imageIou: 0.55 });
  fs.writeFileSync(path.join(importsDir, "legacy-own-model.ts"), legacyTs(legacy));

  const status = store.adoptDownloadedModel();
  assert.ok(status, "the .ts model was installed");
  assert.equal(status.grid, 32);
  assert.equal(status.steps, 50_000);
});

test("a 32³ model dropped in the imports folder auto-installs", () => {
  reset();
  const file = path.join(importsDir, "library-32.json");
  write(file, checkpoint({ steps: 60_000, valLoss: 0.2 }));

  const status = store.adoptDownloadedModel();
  assert.ok(status, "the dropped model was installed");
  assert.equal(status.grid, 32);
  assert.equal(status.steps, 60_000);
});

test("a published model with a better held-out score replaces the same layout from fewer steps", () => {
  reset();
  write(installedFile, checkpoint({ steps: 30_000, imageIou: 0.6, textIou: 0.25, valLoss: 0.3 }));
  store.loadInstalledModel();
  assert.equal(store.modelStatus().steps, 30_000);

  const candidate = checkpoint({ steps: 12_000, imageIou: 0.62, textIou: 0.25, valLoss: 0.29 });
  const status = store.importModelTextIfPreferred(JSON.stringify(candidate), "GitHub trained data");
  assert.ok(status, "the better trained-data model was installed");
  assert.equal(status.steps, 12_000);
  assert.equal(getActiveModel().meta.imageIou, 0.62);
});

test("a higher model revision replaces an older layout with fewer selected steps", () => {
  reset();
  write(installedFile, checkpoint({ steps: 159_764, imageIou: 0.680356, textIou: 0.296137, valLoss: 0.3196, modelRevision: 5 }));
  store.loadInstalledModel();
  assert.equal(store.modelStatus().steps, 159_764);

  const candidate = checkpoint({
    steps: 154_764, imageIou: 0.680356, textIou: 0.313295, valLoss: 0.3196, textFeat: true, modelRevision: 6,
  });
  const status = store.importModelTextIfPreferred(JSON.stringify(candidate), "public-sync");
  assert.ok(status, "the newer revision was installed");
  assert.equal(status.modelRevision, 6);
  assert.equal(store.modelStatus().steps, 154_764);
});

test("a published model with a better text score replaces the same layout from fewer steps", () => {
  reset();
  write(installedFile, checkpoint({ steps: 159_764, imageIou: 0.6, textIou: 0.29, valLoss: 0.4, modelRevision: 5 }));
  store.loadInstalledModel();

  const candidate = checkpoint({ steps: 154_764, imageIou: 0.6, textIou: 0.305, valLoss: 0.4, modelRevision: 5 });
  const status = store.importModelTextIfPreferred(JSON.stringify(candidate), "public-sync");
  assert.ok(status, "the better text model was installed");
  assert.equal(store.modelStatus().textIou, 0.305);
});

test("a published model needs the step margin when the grid differs or text regresses", () => {
  reset();
  write(installedFile, checkpoint({ steps: 30_000, imageIou: 0.6, textIou: 0.25, valLoss: 0.3 }));
  store.loadInstalledModel();

  const wrongGrid = checkpoint({ grid: 64, steps: 12_000, imageIou: 0.7, textIou: 0.25, valLoss: 0.29 });
  assert.equal(store.importModelTextIfPreferred(JSON.stringify(wrongGrid), "GitHub trained data"), null);
  assert.equal(store.modelStatus().steps, 30_000);

  const textDrop = checkpoint({ steps: 12_000, imageIou: 0.65, textIou: 0.2, valLoss: 0.29 });
  assert.equal(store.importModelTextIfPreferred(JSON.stringify(textDrop), "GitHub trained data"), null);
  assert.equal(store.modelStatus().steps, 30_000);
});
