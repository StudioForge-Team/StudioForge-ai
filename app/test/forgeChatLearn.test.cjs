const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

function readCorpusText(root) {
  const folder = path.join(root, "StudioForge", "forge", "chat-training");
  const compact = path.join(folder, "corpus.jsonl.gz");
  if (fs.existsSync(compact)) return zlib.gunzipSync(fs.readFileSync(compact)).toString("utf8");
  const legacy = path.join(folder, "corpus.jsonl");
  return fs.existsSync(legacy) ? fs.readFileSync(legacy, "utf8") : "";
}

test("a finished chat becomes one redacted local lesson", async () => {
  const root = path.join(os.tmpdir(), `sf-chat-learn-${process.pid}-${Date.now()}`);
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const mock = {
    app: { getPath: (name) => name === "temp" ? os.tmpdir() : root, getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  try {
    const trainer = require("../dist-electron/forgeChatTraining.js");
    const status = trainer.rememberForgeChatTurn(
      "How do I save coins with a secret API key abc123?",
      "Use a server Script with DataStoreService.\n```lua\nlocal value = 10 -- api_key = \"sk-secret-value\"\n```\nKeep the value on the server.",
    );
    assert.equal(status.chatLessons, 1);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const corpus = readCorpusText(root);
    assert.match(corpus, /"k":"coding"/);
    assert.doesNotMatch(corpus, /abc123|sk-secret-value/);
    const final = trainer.forgeChatTrainingStatus();
    assert.ok((final.storageBytes ?? 0) > 0, "the compact storage size is reported");
    assert.equal(fs.existsSync(path.join(root, "StudioForge", "forge", "chat-training", "index.json")), false, "no duplicate index file is kept");
    assert.ok(final.quality > 0, `quality missing: ${final.quality}`);
    assert.ok(final.smartsHistory.length >= 1, "no smarts history point");
    assert.equal(final.smartsHistory.at(-1).smarts, final.quality);
  } finally {
    Module._load = load;
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a batch of finished replies from other models becomes local lessons", async () => {
  const root = path.join(os.tmpdir(), `sf-chat-learn-models-${process.pid}-${Date.now()}`);
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const mock = {
    app: { getPath: (name) => name === "temp" ? os.tmpdir() : root, getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  try {
    const trainer = require("../dist-electron/forgeChatTraining.js");
    const status = trainer.rememberForgeChatTurns([
      {
        user: "Write a dash ability with a cooldown.",
        assistant: "Put the cooldown on the server. Check it before the character moves, then set the timer after a dash starts.",
      },
      {
        user: "Write a coin that gives ten coins when touched.",
        assistant: "Make a Part with a Touched event. Give the player ten leaderstats coins and debounce the touch so one part pays once.",
      },
    ]);
    assert.equal(status.chatLessons, 2);
    trainer.flushForgeChatLearning();
    const corpus = readCorpusText(root);
    assert.match(corpus, /dash ability/);
    assert.match(corpus, /coin that gives ten coins/);
    assert.equal(trainer.forgeChatTrainingStatus().chatLessons, 2);
  } finally {
    Module._load = load;
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the Forge chat target gates automatic lesson learning", () => {
  const root = path.join(os.tmpdir(), `sf-chat-target-${process.pid}-${Date.now()}`);
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const mock = {
    app: { getPath: (name) => name === "temp" ? os.tmpdir() : root, getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  try {
    const trainer = require("../dist-electron/forgeChatTraining.js");
    trainer.setForgeChatTrainingEnabled(false);
    assert.equal(
      trainer.rememberForgeChatTurn(
        "Write a coin pickup.",
        "Use a server Script with a Touched event, a debounce and a leaderstats coin reward so one pickup pays once.",
      ),
      null,
    );
    assert.equal(trainer.forgeChatTrainingStatus().chatLessons, 0);
    const chatDir = path.join(root, "StudioForge", "forge", "chat-training");
    assert.equal(fs.existsSync(path.join(chatDir, "index.json")), false, "target off must not rebuild the chat index");
    trainer.setForgeChatTrainingEnabled(true);
    const learned = trainer.rememberForgeChatTurn(
      "Write a coin pickup.",
      "Use a server Script with a Touched event, a debounce and a leaderstats coin reward so one pickup pays once.",
    );
    assert.equal(learned.chatLessons, 1);
    trainer.flushForgeChatLearning();
    assert.equal(trainer.forgeChatTrainingStatus().chatLessons, 1);
  } finally {
    try {
      require("../dist-electron/forgeChatTraining.js").setForgeChatTrainingEnabled(true);
    } catch {
      // The module may not have loaded yet.
    }
    Module._load = load;
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});