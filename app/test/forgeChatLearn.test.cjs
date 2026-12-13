const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("a finished chat becomes one redacted local lesson", async () => {
  const root = path.join(os.tmpdir(), `sf-chat-learn-${process.pid}-${Date.now()}`);
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const mock = {
    app: { getPath: (name) => name === "temp" ? os.tmpdir() : root, getAppPath: () => process.cwd() },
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
    const trainer = require("../dist-electron/forgeChatTraining.js");
    const status = trainer.rememberForgeChatTurn(
      "How do I save coins with a secret API key abc123?",
      "Use a server Script with DataStoreService.\n```lua\nlocal value = 10 -- api_key = \"sk-secret-value\"\n```\nKeep the value on the server.",
    );
    assert.equal(status.chatLessons, 1);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const corpus = fs.readFileSync(
      path.join(root, "StudioForge", "forge", "chat-training", "corpus.jsonl"),
      "utf8",
    );
    assert.match(corpus, /Chat lesson/);
    assert.doesNotMatch(corpus, /abc123|sk-secret-value/);
    const final = trainer.forgeChatTrainingStatus();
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
