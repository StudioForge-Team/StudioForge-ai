const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const zlib = require("node:zlib");

function readCorpusText(root) {
  const folder = path.join(root, "StudioForge", "forge", "chat-training");
  const compact = path.join(folder, "corpus.jsonl.gz");
  if (fs.existsSync(compact)) return zlib.gunzipSync(fs.readFileSync(compact)).toString("utf8");
  const legacy = path.join(folder, "corpus.jsonl");
  return fs.existsSync(legacy) ? fs.readFileSync(legacy, "utf8") : "";
}

async function loadTrainer(root) {
  const mock = {
    app: { getPath: () => root },
    BrowserWindow: { getAllWindows: () => [] },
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

test("an empty local index reports no chat lessons", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-empty-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const result = trainer.retrainForgeChat();
    assert.equal(result.status.previousQuality, 0);
    assert.equal(result.status.examples, 0);
    assert.equal(result.status.chatLessons, 0);
    assert.equal(result.status.quality, 0);
    assert.equal(result.status.coding, 0);
    assert.equal(result.status.planning, 0);
    assert.ok(result.status.checks > 0);
    assert.match(result.message, /No chat lessons yet/i);
    const block = trainer.forgeChatKnowledgeBlock("DataStore save coins", 8_000);
    assert.equal(block, "", "empty index: built-ins never enter the prompt");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an old index file is removed and a stale card is rebuilt on the first lookup", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-migrate-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    trainer.retrainForgeChat();
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    const legacyIndex = path.join(folder, "index.json");
    const statusPath = path.join(folder, "status.json");
    fs.writeFileSync(legacyIndex, JSON.stringify({ version: 2, documents: [{ source: "Forge AI built-in", text: "kill brick" }] }), "utf8");
    const oldStatus = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    fs.writeFileSync(statusPath, JSON.stringify({
      ...oldStatus,
      examples: 38,
      checks: 27,
      message: "Reference match: 100% over 27 held-out prompts.",
    }), "utf8");

    const block = trainer.forgeChatKnowledgeBlock("kill brick", 9_000);
    assert.equal(block, "", "built-ins stay out of the prompt");
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherOnly, true);
    assert.equal(status.examples, 0);
    assert.equal(status.checks, 100);
    assert.equal(status.quality, 0);
    assert.equal(fs.existsSync(legacyIndex), false, "the duplicate index file is removed");
    assert.match(status.message, /Reference coverage/);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a legacy plain chat journal becomes one compact gzip file and drops the old index", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-compact-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    fs.mkdirSync(folder, { recursive: true });
    const question = "How do I make a coin pickup?";
    const answer = "Use a server Script with a debounced Touched event. Give exactly one coin reward and test the touch once.";
    const legacyRecords = Array.from({ length: 40 }, (_, index) => ({
      id: `chat-legacy-${index}`,
      kind: "planning",
      title: `${question} ${index}`,
      text: `Question: ${question} ${index}\n\nAnswer: ${answer} This is copy ${index}.`,
      source: "Chat lesson",
      tags: ["chat", "learned", "planning"],
      question: `${question} ${index}`,
      answer: `${answer} This is copy ${index}.`,
    }));
    const legacyFile = path.join(folder, "corpus.jsonl");
    const legacyText = `${legacyRecords.map((record) => JSON.stringify(record)).join("\n")}\n`;
    fs.writeFileSync(legacyFile, legacyText, "utf8");
    const legacyIndex = path.join(folder, "index.json");
    fs.writeFileSync(legacyIndex, JSON.stringify({ version: 3, documents: legacyRecords }), "utf8");
    const before = Buffer.byteLength(legacyText, "utf8") + fs.statSync(legacyIndex).size;

    const trainer = await loadTrainer(root);
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.chatLessons, 40);
    const compactFile = path.join(folder, "corpus.jsonl.gz");
    assert.equal(fs.existsSync(compactFile), true);
    assert.equal(fs.existsSync(legacyFile), false, "the old plain journal is removed after migration");
    assert.equal(fs.existsSync(legacyIndex), false, "the old index is removed after migration");
    const after = fs.statSync(compactFile).size;
    assert.ok(after * 10 < before, `compact journal should be far smaller: ${after} vs ${before}`);
    assert.match(trainer.forgeChatKnowledgeBlock("coin pickup debounced touch", 8_000), /debounced Touched event/);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a damaged compact journal is kept as a .damaged copy instead of being deleted", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-damaged-gz-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    fs.mkdirSync(folder, { recursive: true });
    const broken = "not a gzip journal";
    fs.writeFileSync(path.join(folder, "corpus.jsonl.gz"), broken, "utf8");
    const trainer = await loadTrainer(root);
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.chatLessons, 0);
    assert.equal(fs.existsSync(path.join(folder, "corpus.jsonl.gz")), false, "the unreadable live file is moved aside");
    const damaged = fs.readdirSync(folder).filter((name) => name.startsWith("corpus.jsonl.gz.damaged-"));
    assert.equal(damaged.length, 1, "one damaged copy is kept");
    assert.equal(fs.readFileSync(path.join(folder, damaged[0]), "utf8"), broken, "the copy keeps the damaged bytes");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a malformed legacy journal is kept as a .damaged copy instead of being deleted", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-damaged-legacy-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    fs.mkdirSync(folder, { recursive: true });
    const broken = "not-json\n{bad json\n";
    const legacyFile = path.join(folder, "corpus.jsonl");
    fs.writeFileSync(legacyFile, broken, "utf8");
    const trainer = await loadTrainer(root);
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.chatLessons, 0);
    assert.equal(fs.existsSync(legacyFile), false, "the bad legacy file is moved aside");
    const damaged = fs.readdirSync(folder).filter((name) => name.startsWith("corpus.jsonl.damaged-"));
    assert.equal(damaged.length, 1, "one damaged copy is kept");
    assert.equal(fs.readFileSync(path.join(folder, damaged[0]), "utf8"), broken, "the copy keeps the malformed lines");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("duplicate lessons merge to one row and keep the refined copy", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-dedupe-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    fs.mkdirSync(folder, { recursive: true });
    const question = "How do I make a coin pickup?";
    const answer = "Use a server Script with a debounced Touched event and one coin reward.";
    const text = `Question: ${question}\n\nAnswer: ${answer}`;
    const legacy = [
      { id: "raw-copy", kind: "coding", title: question, text, source: "Chat lesson", tags: ["chat", "learned", "coding"], question, answer },
      { id: "refined-copy", kind: "coding", title: "Coin pickup with one reward", text, source: "Chat lesson", tags: ["chat", "learned", "coding", "coin"], trainedBy: "Local Test Teacher", question, answer },
    ];
    fs.writeFileSync(path.join(folder, "corpus.jsonl"), `${legacy.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
    const trainer = await loadTrainer(root);
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.chatLessons, 1);
    const rows = zlib.gunzipSync(fs.readFileSync(path.join(folder, "corpus.jsonl.gz"))).toString("utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].i, "refined-copy");
    assert.equal(rows[0].b, "Local Test Teacher");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a refined lesson outranks an otherwise equal raw lesson", () => {
  const { buildForgeChatIndex, searchForgeChatIndex } = require("../dist-electron/forgeChatCorpus.js");
  const question = "How do I make a dash with a cooldown?";
  const answer = "Use a LocalScript for input and a server Script for the dash cooldown.";
  const base = {
    kind: "coding",
    title: "Dash with cooldown",
    text: `Question: ${question}\n\nAnswer: ${answer}`,
    source: "Chat lesson",
    tags: ["chat", "learned", "coding", "dash", "cooldown"],
    question,
    answer,
  };
  const index = buildForgeChatIndex([
    { ...base, id: "raw-dash" },
    { ...base, id: "refined-dash", trainedBy: "Local Test Teacher" },
  ]);
  const hits = searchForgeChatIndex(index, "dash cooldown", 2);
  assert.equal(hits[0].id, "refined-dash");
  assert.ok(hits[0].score > hits[1].score, "the refined copy has a higher score");
});

test("a full-game request ranks a complete two-script lesson above a single feature", () => {
  const { buildForgeChatIndex, searchForgeChatIndex } = require("../dist-electron/forgeChatCorpus.js");
  const fullGame = {
    id: "full-game-obby",
    kind: "coding",
    source: "Chat lesson",
    title: "Build a complete checkpoint obby",
    text: [
      "Question: Build a complete checkpoint obby",
      "",
      "Answer: Put the server Script in ServerScriptService and the client LocalScript in StarterPlayerScripts. The server owns leaderstats and saves progress with DataStoreService. The client builds a ScreenGui HUD.",
      "",
      "```lua",
      "local leaderstats = Instance.new(\"Folder\")",
      "```",
      "",
      "```lua",
      "local gui = Instance.new(\"ScreenGui\")",
      "```",
    ].join("\n"),
    tags: ["chat", "learned", "coding", "obby", "checkpoint"],
  };
  const single = {
    id: "single-checkpoint",
    kind: "coding",
    source: "Chat lesson",
    title: "Save a checkpoint obby stage with leaderstats",
    text: [
      "Question: How do I save a checkpoint obby stage with leaderstats?",
      "",
      "Answer: Use one server Script in ServerScriptService with leaderstats and a DataStoreService save.",
      "",
      "```lua",
      "local store = DataStoreService:GetDataStore(\"Saves\")",
      "```",
    ].join("\n"),
    tags: ["chat", "learned", "coding", "obby", "checkpoint", "leaderstats", "datastore"],
  };
  const index = buildForgeChatIndex([single, fullGame]);
  const fullHits = searchForgeChatIndex(index, "build a complete checkpoint obby", 2);
  assert.equal(fullHits[0].id, "full-game-obby", "the two-script game lesson wins a full-game request");
  const singleHits = searchForgeChatIndex(index, "save a checkpoint obby stage with leaderstats", 2);
  assert.equal(singleHits[0].id, "single-checkpoint", "a feature request still finds the single feature lesson");
});

test("a full-game request adds the core-loop guide to the knowledge block", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-fullgame-guide-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    trainer.rememberForgeChatTurn(
      "Build a complete checkpoint obby",
      "Put a server Script in ServerScriptService and a client LocalScript in StarterPlayerScripts.\n```lua\nlocal Players = game:GetService(\"Players\")\nprint(\"server\")\n```\nThe server owns leaderstats and saves progress with DataStoreService.\n```lua\nlocal gui = Instance.new(\"ScreenGui\")\ngui.Parent = Players.LocalPlayer:WaitForChild(\"PlayerGui\")\n```\nThis obby saves the Stage and shows it in the HUD.",
    );
    trainer.flushForgeChatLearning();
    const block = trainer.forgeChatKnowledgeBlock("build a complete checkpoint obby", 12_000);
    assert.match(block, /For a full game: start from the reference's core loop/);
    assert.match(block, /ServerScriptService/);
    assert.match(block, /StarterPlayerScripts/);
    const feature = trainer.forgeChatKnowledgeBlock("how do I make a coin pickup", 12_000);
    assert.doesNotMatch(feature, /For a full game: start from the reference's core loop/);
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

test("teacher lessons are the only chat lessons and the old switch stays on", async () => {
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
    const corpus = readCorpusText(root);
    assert.equal(corpus.trim().split("\n").length, 250);
    assert.match(corpus, /teacher lesson 249/);
    assert.doesNotMatch(corpus, /Forge AI built-in/);
    const compactRows = corpus.trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(compactRows.every((row) => /^I will /.test(row.th || "")), "every raw chat lesson stores a thinking plan");
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    assert.equal(fs.existsSync(path.join(folder, "index.json")), false, "no duplicate index file is kept");
    assert.equal(fs.existsSync(path.join(folder, "corpus.jsonl")), false, "only the compact gzip journal is kept");
    assert.equal(fs.existsSync(path.join(folder, "corpus.jsonl.gz")), true);
    assert.ok((final.storageBytes ?? Infinity) < 30_000, `250 lessons should stay under 30 KB, got ${final.storageBytes}`);
    const folderBytes = fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile()).reduce((sum, entry) => sum + fs.statSync(path.join(folder, entry.name)).size, 0);
    const savedStatus = JSON.parse(fs.readFileSync(path.join(folder, "status.json"), "utf8"));
    assert.equal(savedStatus.storageBytes, folderBytes, "the saved status stores the real folder size");
    assert.equal(final.storageBytes, folderBytes, "the live status stores the real folder size");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("retired uncopylocked-game journals and the import manifest are removed", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-retired-games-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    fs.mkdirSync(folder, { recursive: true });
    const gameRecord = {
      id: "game-1",
      kind: "coding",
      title: "Game code",
      text: "local retiredGameMarker = true",
      source: "uncopylocked.rbxl",
      tags: ["coding"],
    };
    fs.writeFileSync(path.join(folder, "games.jsonl.gz"), zlib.gzipSync(Buffer.from(`${JSON.stringify(gameRecord)}\n`)), { mode: 0o600 });
    fs.writeFileSync(path.join(folder, "games.jsonl"), `${JSON.stringify(gameRecord)}\n`, "utf8");
    fs.writeFileSync(path.join(folder, "games.jsonl.gz.damaged-1"), "damaged", "utf8");
    fs.writeFileSync(path.join(folder, "auto-import.json"), JSON.stringify({ "uncopylocked.rbxl": "1:1" }), "utf8");
    fs.writeFileSync(path.join(folder, "auto-import.json.tmp-1-2"), "tmp", "utf8");

    const trainer = await loadTrainer(root);
    trainer.registerForgeChatIpc();
    for (const name of ["games.jsonl.gz", "games.jsonl", "games.jsonl.gz.damaged-1", "auto-import.json", "auto-import.json.tmp-1-2"]) {
      assert.equal(fs.existsSync(path.join(folder, name)), false, `${name} is removed at startup`);
    }
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.examples, 0);
    assert.equal(status.chatLessons, 0);
    assert.equal(trainer.forgeChatKnowledgeBlock("retiredGameMarker", 8_000), "");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the own-model lesson file keeps chat speech, thinking plans and full chat prose", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-own-lesson-file-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  process.env.LOCALAPPDATA = root;
  delete process.env.SF_RESOURCES_PATH;
  const appRoot = path.join(__dirname, "..");
  const mock = {
    app: { getPath: () => root, getAppPath: () => appRoot },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
  };
  const load = Module._load;
  try {
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    fs.mkdirSync(folder, { recursive: true });
    const rows = [
      { i: "s1", k: "speech", q: "hey", a: "Hey! What are we building today?", th: "I will answer in a short, warm voice and stay friendly." },
      { i: "p1", k: "planning", q: "tycoon core loop", a: "Start with the core loop: earn, spend, unlock. Test one purchase and a rejoin." },
      { i: "b1", k: "building", q: "lobby spawn layout", a: "Place the spawn near the center of the lobby with clear signs and room for six players." },
      { i: "c1", k: "coding", q: "make a print script", a: "Use a Script in ServerScriptService.\n```lua\nprint(1)\n```\nRun the game and check the Output window." },
      { i: "old1", k: "coding", q: "who are you", a: "I am Forge V1.0, your local Roblox coding assistant. Tell me what to build.", th: "Return only one JSON object." },
    ];
    fs.writeFileSync(path.join(folder, "corpus.jsonl.gz"), zlib.gzipSync(Buffer.from(`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8")));
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return mock;
      return load.call(this, request, parent, isMain);
    };
    const file = require.resolve("../dist-electron/forgeStudentTrainer.js");
    delete require.cache[file];
    const student = require(file);
    const built = student.buildForgeOwnModelLessonFile(path.join(root, "StudioForge AI", "student"));
    assert.equal(built.chatLessons, 5);
    assert.equal(built.chatSpeech, 2);
    assert.equal(built.chatPlans, 5);
    assert.ok(built.bankLessons > 100, "the bundled bank still joins the lesson file");
    const lessons = fs.readFileSync(built.file, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const chatRows = lessons.filter((row) => row.weight === 8);
    assert.equal(chatRows.length, 5, "chat lessons get the extra sampling weight");
    const byQuestion = new Map(chatRows.map((row) => [row.messages[0].content, row]));
    const speech = byQuestion.get("hey");
    assert.equal(speech.stage, "speech");
    assert.equal(speech.think, "I will answer in a short, warm voice and stay friendly.");
    assert.equal(speech.messages[1].content, "Hey! What are we building today?", "the speech lesson keeps its whole warm answer");
    const planning = byQuestion.get("tycoon core loop");
    assert.equal(planning.stage, "planning");
    assert.match(planning.think, /earn and spend loop/i, "a chat lesson without a saved plan gets a fitting local thinking plan");
    const building = byQuestion.get("lobby spawn layout");
    assert.equal(building.stage, "building");
    assert.match(building.think, /^I will /);
    const coding = byQuestion.get("make a print script");
    assert.equal(coding.stage, "roblox-chat");
    assert.match(coding.think, /ServerScriptService/i);
    assert.match(coding.messages[1].content, /Use a Script in ServerScriptService\./);
    assert.match(coding.messages[1].content, /```lua/, "a coding chat lesson keeps its placement prose and code");
    const legacy = byQuestion.get("who are you");
    assert.equal(legacy.stage, "speech", "the trainer reads the same repaired kind as chat memory");
    assert.match(legacy.think, /^I will introduce myself as Forge V1\.0/, "the trainer reads the same cleaned fallback plan as chat memory");
    assert.match(fs.readFileSync(built.file, "utf8"), /"weight":8/);
  } finally {
    Module._load = load;
    try { delete require.cache[require.resolve("../dist-electron/forgeStudentTrainer.js")]; } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
