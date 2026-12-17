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

test("an empty teacher-only index says that no game files are added", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-empty-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const result = trainer.retrainForgeChat();
    assert.equal(result.status.files, 0);
    assert.equal(result.status.selectedFiles, 0);
    assert.equal(result.status.previousQuality, 0);
    assert.equal(result.status.examples, 0);
    assert.equal(result.status.quality, 0);
    assert.equal(result.status.coding, 0);
    assert.equal(result.status.planning, 0);
    assert.ok(result.status.checks > 0);
    assert.match(result.message, /no game files are added/i);
    const block = trainer.forgeChatKnowledgeBlock("DataStore save coins", 8_000);
    assert.equal(block, "", "teacher lessons only: built-ins never enter the prompt");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an old index and a stale card are rebuilt together on the first lookup", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-migrate-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    trainer.retrainForgeChat();
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    const indexPath = path.join(folder, "index.json");
    const statusPath = path.join(folder, "status.json");
    const oldIndex = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    fs.writeFileSync(indexPath, JSON.stringify({ ...oldIndex, version: 2 }), "utf8");
    const oldStatus = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    fs.writeFileSync(statusPath, JSON.stringify({
      ...oldStatus,
      examples: 38,
      checks: 27,
      message: "Reference match: 100% over 27 held-out prompts.",
    }, null, 2), "utf8");

    const block = trainer.forgeChatKnowledgeBlock("kill brick", 9_000);
    assert.equal(block, "", "built-ins stay out of the prompt");
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherOnly, true);
    assert.equal(status.examples, 0);
    assert.equal(status.checks, 100);
    assert.equal(status.quality, 0);
    assert.equal(JSON.parse(fs.readFileSync(indexPath, "utf8")).version, 3);
    assert.match(status.message, /Reference coverage/);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a built-in topic returns no prompt block while teacher lessons are forced", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-focus-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    trainer.retrainForgeChat();
    const block = trainer.forgeChatKnowledgeBlock("sprint stamina bar", 9_600);
    assert.equal(block, "");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the trainer refuses game files and keeps the chat index teacher-only", async () => {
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
    assert.equal(block, "", "no game files or built-ins enter the prompt");

    // Train now rebuilds only the chat index; it does not touch Forge 3D or the file picker.
    const retrained = trainer.retrainForgeChat();
    assert.equal(retrained.ok, true);
    assert.ok(retrained.status.trainedAt);
    assert.equal(retrained.status.quality, 0);
    assert.equal(retrained.status.examples, 0);
    assert.match(retrained.message, /Reference coverage/);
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

test("two learned chat turns can reach one prompt", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-two-lessons-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const first = trainer.rememberForgeChatTurn(
      "How do I save coins with DataStoreService?",
      "Use a server Script with DataStoreService. UpdateAsync stores the player's coins, and pcall handles a failed request.",
    );
    const second = trainer.rememberForgeChatTurn(
      "How do I add a dash cooldown?",
      "Use a server Script with a cooldown table. Check the last dash time before moving the character and set it after a dash.",
    );
    assert.equal(first.chatLessons, 1);
    assert.equal(second.chatLessons, 2);
    trainer.flushForgeChatLearning();
    const block = trainer.forgeChatKnowledgeBlock("DataStore coins dash cooldown", 8_000);
    assert.match(block, /DataStoreService/);
    assert.match(block, /cooldown table/);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("teacher lessons are always the only chat reference and the old switch stays on", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-only-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const starter = trainer.forgeChatTrainingStatus();
    assert.equal(starter.teacherOnly, true);
    assert.equal(starter.examples, 0);
    assert.equal(starter.coding, 0);
    assert.equal(starter.planning, 0);
    assert.equal(starter.speech, 0);
    assert.equal(starter.building, 0);
    assert.equal(trainer.forgeChatKnowledgeBlock("DataStore save coins", 8_000), "");

    const learned = trainer.rememberForgeChatTurn(
      "How do I save coins with DataStoreService?",
      "Use a server Script with DataStoreService. UpdateAsync stores the player's coins, and pcall handles a failed request.",
    );
    assert.equal(learned.teacherOnly, true);
    assert.equal(learned.examples, 1);
    assert.equal(learned.coding, 1);
    assert.equal(learned.planning, 0);
    trainer.flushForgeChatLearning();
    const local = trainer.forgeChatKnowledgeBlock("DataStore coins", 8_000);
    assert.match(local, /DataStoreService/);
    assert.match(local, /local lessons/i);
    assert.doesNotMatch(local, /built-in Roblox patterns/i);

    const ignored = trainer.setForgeChatTeacherOnly(false);
    assert.equal(ignored.teacherOnly, true);
    assert.equal(ignored.examples, 1);
    const stillLocal = trainer.forgeChatKnowledgeBlock("sprint stamina bar", 9_600);
    assert.doesNotMatch(stillLocal, /Sprint stamina/i);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a teacher lesson is recalled even when a built-in pattern would have outranked it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-lesson-wins-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    trainer.rememberForgeChatTurn(
      "How do I keep player inventory between servers?",
      "Store the player's inventory in a DataStore when they leave, then load it when they join. Keep a backup copy of each player's items.",
    );
    trainer.flushForgeChatLearning();
    const block = trainer.forgeChatKnowledgeBlock("how do I save player progress", 8_000);
    assert.match(block, /inventory/i);
    assert.match(block, /local lessons/i);
    assert.doesNotMatch(block, /built-in/i);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the teacher keeps every finished lesson with no 200-turn cap", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-infinite-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const turns = Array.from({ length: 250 }, (_, index) => ({
      user: `How do I make teacher lesson ${index} for a Roblox coin?`,
      assistant: `Teacher lesson ${index}: use a server Script, check the player, and test the coin once. This unique pattern stays in the local teacher memory.`,
    }));
    const status = trainer.rememberForgeChatTurns(turns);
    assert.equal(status.chatLessons, 250);
    assert.equal(status.examples, 250);
    trainer.flushForgeChatLearning();
    const final = trainer.forgeChatTrainingStatus();
    assert.equal(final.chatLessons, 250);
    assert.equal(final.examples, 250);
    const corpus = fs.readFileSync(
      path.join(root, "StudioForge", "forge", "chat-training", "corpus.jsonl"),
      "utf8",
    );
    assert.equal(corpus.trim().split("\n").length, 250);
    assert.match(corpus, /teacher lesson 249/);
    assert.doesNotMatch(corpus, /Forge AI built-in/);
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
