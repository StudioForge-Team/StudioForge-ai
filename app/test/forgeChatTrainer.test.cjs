const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDom } = require("rbx-dom");

function writePlace(file, source) {
  const dom = createDom({
    className: "DataModel",
    children: [{
      className: "ServerScriptService",
      children: [{
        className: "Script",
        name: "ShopService",
        properties: { Source: source },
      }],
    }],
  });
  fs.writeFileSync(file, dom.toBinary({ compression: "none" }));
}

async function loadTrainer(root) {
  const mock = {
    app: { getPath: () => root },
    BrowserWindow: { getAllWindows: () => [] },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: { handle: () => undefined },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  try {
    const file = require.resolve("../dist-electron/forgeChatTraining.js");
    delete require.cache[file];
    return require(file);
  } finally {
    Module._load = load;
  }
}

test("a built-in-only index says that no game files are added", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-empty-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const result = trainer.retrainForgeChat();
    assert.equal(result.status.files, 0);
    assert.equal(result.status.selectedFiles, 0);
    assert.equal(result.status.previousQuality, 0);
    assert.ok(result.status.checks > 0);
    const block = trainer.forgeChatKnowledgeBlock("DataStore save coins", 8_000);
    assert.match(block, /No game files are added/);
    assert.doesNotMatch(block, /learned these patterns on this PC/);
    assert.match(block, /built-in Roblox patterns/i);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the trainer refuses game files and keeps the chat index built-in only", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-trainer-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const bad = path.join(root, "bad.rbxm");
    fs.writeFileSync(bad, "this is not a Roblox file");
    const rejected = await trainer.importForgeChatFiles([bad]);
    assert.equal(rejected.ok, false);
    assert.match(rejected.message, /learns from finished chats only/i);

    const good = path.join(root, "shop.rbxl");
    writePlace(good, [
      "--!strict",
      "local secretKey = \"actual-private-key\"",
      "local DataStoreService = game:GetService(\"DataStoreService\")",
      "local store = DataStoreService:GetDataStore(\"Shop\")",
      "local function save(player)",
      "  store:UpdateAsync(tostring(player.UserId), function(old)",
      "    return old or { coins = 0 }",
      "  end)",
      "end",
    ].join("\n"));
    const empty = path.join(root, "empty.rbxm");
    const emptyDom = createDom({ className: "DataModel", children: [] });
    fs.writeFileSync(empty, emptyDom.toBinary({ compression: "none" }));
    const learned = await trainer.importForgeChatFiles([good, empty]);
    assert.equal(learned.ok, false);
    assert.match(learned.message, /does not read game files/i);
    assert.equal(learned.status.files, 0);
    assert.equal(learned.status.selectedFiles, 0);
    assert.equal(learned.status.contributedFiles, 0);
    const block = trainer.forgeChatKnowledgeBlock("DataStore save coins", 8_000);
    assert.match(block, /No game files are added/);
    assert.doesNotMatch(block, /ShopService|actual-private-key/);

    // Train now rebuilds only the chat index; it does not touch Forge 3D or the file picker.
    const retrained = trainer.retrainForgeChat();
    assert.equal(retrained.ok, true);
    assert.ok(retrained.status.trainedAt);
    assert.ok(retrained.status.quality > 0);
    assert.match(retrained.message, /Reference match/);
    assert.equal(retrained.status.files, 0);
    assert.equal(retrained.status.selectedFiles, 0);
    assert.ok(retrained.status.checks > 0);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("automatic training does not add a game file to Forge V1.0", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-auto-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const good = path.join(root, "auto-shop.rbxl");
    writePlace(good, [
      "local DataStoreService = game:GetService(\"DataStoreService\")",
      "local store = DataStoreService:GetDataStore(\"AutoShop\")",
      "local function save(player)",
      "  store:SetAsync(tostring(player.UserId), { coins = 0 })",
      "end",
    ].join("\n"));
    const pack = path.join(root, "extra.sfpack");
    fs.writeFileSync(pack, "not a real pack");
    assert.deepEqual(new Set(trainer.listForgeChatAutoFiles([good, pack])), new Set([good, pack]));

    const first = await trainer.autoImportForgeChatTraining([good]);
    assert.equal(first.ok, false);
    assert.equal(first.status.files, 0);
    assert.equal(first.status.selectedFiles, 0);
    assert.match(first.message, /learns from finished chats only/i);

    const second = await trainer.autoImportForgeChatTraining([good]);
    assert.equal(second, null);

    // The processed-file manifest survives a process restart, so the file is not learned twice.
    const restarted = await loadTrainer(root);
    const third = await restarted.autoImportForgeChatTraining([good]);
    assert.equal(third, null);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("private local files add every script and long-script chunks", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-private-"));
  try {
    const names = Array.from({ length: 8 }, (_, index) => `PrivateSystem${index + 1}`);
    const children = names.map((name, index) => ({
      className: "Script",
      name,
      properties: { Source: `local System${index + 1} = true\n-- private-pattern-${index + 1}` },
    }));
    children.push({
      className: "Script",
      name: "LongPrivateSystem",
      properties: {
        Source: `${Array.from({ length: 240 }, (_, index) => `local longValue${index} = ${index}`).join("\n")}\n-- tail-marker-private`,
      },
    });
    const file = path.join(root, "private-game.rbxl");
    const dom = createDom({
      className: "DataModel",
      children: [{ className: "ServerScriptService", children }],
    });
    fs.writeFileSync(file, dom.toBinary({ compression: "none" }));

    const { readForgeChatFile } = require("../dist-electron/forgeChatCorpus.js");
    const learned = readForgeChatFile(file);
    assert.equal(learned.scripts, 9);
    const coding = learned.records.filter((record) => record.kind === "coding");
    assert.ok(coding.length >= 10, "every script and a second long-script chunk is indexed");
    for (const name of [...names, "LongPrivateSystem"]) {
      assert.ok(coding.some((record) => record.title.includes(name)), `${name} is indexed`);
    }
    assert.ok(coding.some((record) => record.text.includes("tail-marker-private")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a large private file keeps planning and all three long-script chunks", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-large-private-"));
  try {
    const children = Array.from({ length: 24 }, (_, index) => ({
      className: "Script",
      name: `LargePrivateSystem${index + 1}`,
      properties: {
        Source: `${Array.from({ length: 380 }, (_, line) => `local longValue${line} = ${line}`).join("\n")}\n-- large-tail-marker-${index + 1}`,
      },
    }));
    const file = path.join(root, "large-private-game.rbxl");
    const dom = createDom({
      className: "DataModel",
      children: [{ className: "ServerScriptService", children }],
    });
    fs.writeFileSync(file, dom.toBinary({ compression: "none" }));

    const { readForgeChatFile } = require("../dist-electron/forgeChatCorpus.js");
    const learned = readForgeChatFile(file);
    const planning = learned.records.filter((record) => record.kind === "planning");
    const coding = learned.records.filter((record) => record.kind === "coding");
    assert.equal(planning.length, 1);
    assert.equal(coding.length, 72);
    assert.ok(learned.records.length <= 80);
    assert.ok(coding.some((record) => record.text.includes("large-tail-marker-24")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a game file never enters the chat corpus", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-replace-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const file = path.join(root, "replace-shop.rbxl");
    const corpusFile = path.join(root, "StudioForge", "forge", "chat-training", "corpus.jsonl");
    writePlace(file, "-- old-training-marker\nlocal OldSystem = true");
    await trainer.importForgeChatFiles([file]);
    const first = fs.existsSync(corpusFile) ? fs.readFileSync(corpusFile, "utf8") : "";
    assert.doesNotMatch(first, /old-training-marker/);

    writePlace(file, "-- new-training-marker\nlocal NewSystem = true");
    await trainer.importForgeChatFiles([file]);
    const corpus = fs.existsSync(corpusFile) ? fs.readFileSync(corpusFile, "utf8") : "";
    assert.doesNotMatch(corpus, /old-training-marker|new-training-marker/);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("automatic training drains more files than one batch holds", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-auto-batch-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const files = Array.from({ length: 21 }, (_, index) => {
      const file = path.join(root, `unreadable-${index}.rbxl`);
      fs.writeFileSync(file, `not a Roblox file ${index}`);
      return file;
    });
    const first = await trainer.autoImportForgeChatTraining(files);
    assert.ok(first);
    assert.equal(first.ok, false);
    const second = await trainer.autoImportForgeChatTraining(files);
    assert.ok(second);
    const third = await trainer.autoImportForgeChatTraining(files);
    assert.equal(third, null);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
