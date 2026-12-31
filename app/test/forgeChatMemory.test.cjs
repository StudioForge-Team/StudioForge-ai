const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

function tempRoot(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `studioforge-chat-memory-${label}-`));
}

function restoreLocalAppData(root, old) {
  if (old === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = old;
  fs.rmSync(root, { recursive: true, force: true });
}

test("remember commands, names and preferences become local chat memory facts", () => {
  const root = tempRoot("facts");
  const old = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const memory = require("../dist-electron/forgeChatMemory.js");
    const remember = memory.handleForgeChatMemoryCommand("remember that my game is called Blox Hunt");
    assert.equal(remember.action, "remember");
    assert.equal(remember.reply, "Got it. I will remember: your game is called Blox Hunt.");
    assert.match(remember.status, /chat memory/i);
    const named = memory.handleForgeChatMemoryCommand("my name is Alex");
    assert.equal(named.action, "remember");
    assert.equal(named.reply, "Got it. I will call you Alex.");
    const renamed = memory.handleForgeChatMemoryCommand("call me Sam");
    assert.equal(renamed.reply, "Got it. I will call you Sam.");
    const pref = memory.handleForgeChatMemoryCommand("I like pizza");
    assert.equal(pref.action, "remember");
    assert.equal(pref.reply, "Got it. I will remember: you like pizza.");
    const colour = memory.handleForgeChatMemoryCommand("my favourite colour is blue");
    assert.equal(colour.reply, "Got it. I will remember: your favourite colour is blue.");
    const facts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.deepEqual(
      facts,
      [
        "Your game is called Blox Hunt.",
        "Your name is Sam.",
        "You like pizza.",
        "Your favourite colour is blue.",
      ],
      "a new name replaces the old name and facts keep their order",
    );
    const block = memory.forgeChatMemoryBlock();
    assert.match(block, /^## Forge V1\.0 chat memory\n/);
    assert.match(block, /- Your name is Sam\./);
    assert.match(block, /Never invent a fact/);
    assert.equal(fs.existsSync(path.join(root, "StudioForge", "forge", "chat-training", "memory.json")), true);
    // Normal tasks and questions never become memory commands.
    assert.equal(memory.handleForgeChatMemoryCommand("how do I make a coin pickup?"), null);
    assert.equal(memory.handleForgeChatMemoryCommand("what is my name?"), null);
    assert.equal(memory.handleForgeChatMemoryCommand("remember what I asked before"), null);
    assert.equal(memory.handleForgeChatMemoryCommand("I like how you did that"), null);
    assert.equal(memory.handleForgeChatMemoryCommand("forget it"), null);
    assert.equal(memory.handleForgeChatMemoryCommand("a part is a brick"), null);
    assert.equal(memory.handleForgeChatMemoryCommand("my game is called Blox Hunt, can you help me add coins?"), null, "a fact followed by a request goes to the model");
    assert.equal(memory.handleForgeChatMemoryCommand("my favourite colour is blue, please make a GUI"), null);
    assert.equal(memory.handleForgeChatMemoryCommand("my name is Alex, can you help"), null);
    assert.deepEqual(memory.extractForgeChatMemory("I like how you did that"), []);
  } finally {
    restoreLocalAppData(root, old);
  }
});

test("taught words and learned web definitions are saved and can be forgotten", () => {
  const root = tempRoot("words");
  const old = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const memory = require("../dist-electron/forgeChatMemory.js");
    const taught = memory.handleForgeChatMemoryCommand("no, zzzqx means hello");
    assert.equal(taught.action, "teach-word");
    assert.equal(taught.reply, 'Got it. "zzzqx" means hello. I will remember that.');
    const learned = memory.rememberForgeChatWordAnswer(
      "what does skibidi mean?",
      "Skibidi is a gibberish word spread by Skibidi Toilet. [1]\n\nSources:\n1. Merriam-Webster: https://example.test/skibidi",
    );
    assert.equal(learned, "skibidi");
    const facts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.ok(facts.includes('The word "zzzqx" means: hello.'), facts.join(" | "));
    assert.ok(facts.includes('The word "skibidi" means: Skibidi is a gibberish word spread by Skibidi Toilet.'), facts.join(" | "));
    const long = memory.rememberForgeChatWordAnswer(
      "what does flibbertigibbet mean?",
      'StudioForge Search results for "what does flibbertigibbet mean?":\n\nYou have likely seen this word in old books. "Flibbertigibbet" is a silly, flighty person who talks too much. [1]\n\nSources:\n1. Example: https://example.test/word',
    );
    assert.equal(long, "flibbertigibbet");
    let allFacts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.ok(
      allFacts.includes('The word "flibbertigibbet" means: "Flibbertigibbet" is a silly, flighty person who talks too much.'),
      "a sentence that starts with the word is saved as the definition",
    );
    const huge = memory.rememberForgeChatWordAnswer("define zargle", "StudioForge Search results for x:\n\nZargle is " + "a very long explanation ".repeat(20) + ". [1]");
    assert.equal(huge, "zargle");
    const hugeFact = memory.readForgeChatMemory().map((fact) => fact.text).find((text) => text.includes("zargle"));
    assert.ok(hugeFact && hugeFact.length <= 240 && hugeFact.endsWith("."), `a long web definition still fits one fact: ${hugeFact && hugeFact.length}`);
    const linked = memory.rememberForgeChatWordAnswer("what does wug mean?", 'A "wug" is a made-up test word in linguistics. [[1]](https://example.test/wug)');
    assert.equal(linked, "wug");
    const linkedFact = memory.readForgeChatMemory().map((fact) => fact.text).find((text) => text.includes("wug"));
    assert.equal(linkedFact, 'The word "wug" means: A "wug" is a made-up test word in linguistics.', "inline source links are stripped from a word fact");
    assert.equal(memory.forgeChatLookupWord("what does skibidi mean?"), "skibidi");
    assert.equal(memory.forgeChatLookupWord("define the"), "");
    assert.equal(memory.forgeChatLookupWord("how do I make a coin pickup?"), "");
    assert.equal(
      memory.rememberForgeChatWordAnswer("how do I save coins?", "Use a server Script with DataStoreService."),
      "",
      "a normal how-to answer never becomes a word memory fact",
    );
    const removed = memory.handleForgeChatMemoryCommand("forget that zzzqx means hello");
    assert.equal(removed.action, "forget");
    assert.match(removed.reply, /Forgot it\. I removed 1 saved fact/);
    assert.ok(!memory.readForgeChatMemory().some((fact) => fact.text.includes("zzzqx")));
    assert.ok(memory.readForgeChatMemory().some((fact) => fact.text.includes("skibidi")), "other facts stay");
    const missing = memory.handleForgeChatMemoryCommand("forget that my car is red");
    assert.match(missing.reply, /I do not have a saved fact that matches "my car is red"/);
    assert.equal(memory.learnForgeChatMemoryFromTeacher(["You own a cat."], "my name is Alex"), 0, "an invented teacher fact is rejected");
    assert.equal(
      memory.learnForgeChatMemoryFromTeacher(["Your name is Alex.", "You own a cat."], "my name is Alex"),
      1,
      "only the fact grounded in the user's own turn is kept",
    );
  } finally {
    restoreLocalAppData(root, old);
  }
});

test("finished chat turns feed chat memory, even when the turn is too short for a lesson", async () => {
  const root = tempRoot("turns");
  const old = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const mock = {
    app: { getPath: (name) => (name === "temp" ? os.tmpdir() : root), getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
    shell: { openPath: async () => "" },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  const file = require.resolve("../dist-electron/forgeChatTraining.js");
  delete require.cache[file];
  let trainer = null;
  try {
    trainer = require(file);
    const memory = require("../dist-electron/forgeChatMemory.js");
    trainer.setForgeChatTrainingEnabled(false);
    trainer.rememberForgeChatTurns([
      { user: "my name is Alex", assistant: "Got it. I will call you Alex." },
      { user: "How do I make a coin pickup?", assistant: "Use a server Script with a Touched event and a debounce so one pickup pays once." },
    ]);
    let facts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.ok(facts.includes("Your name is Alex."), facts.join(" | "));
    assert.ok(!facts.some((fact) => /coin pickup/i.test(fact)), "a task is not a personal fact");
    trainer.flushForgeChatLearning();
    const short = trainer.rememberForgeChatTurns([{ user: "call me Sam", assistant: "Got it." }]);
    assert.equal(short, null, "a tiny turn is not saved as a lesson");
    facts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.ok(facts.includes("Your name is Sam."), "chat memory still learns from a short turn");
    trainer.setForgeChatTrainingEnabled(true);
  } finally {
    try {
      require("../dist-electron/forgeChatTraining.js").setForgeChatTrainingEnabled(true);
      require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null);
    } catch {
      // The module may not have loaded.
    }
    Module._load = load;
    restoreLocalAppData(root, old);
  }
});

test("memory recall and word lookups stay local, while other questions still use web search", () => {
  const root = tempRoot("routing");
  const old = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const memory = require("../dist-electron/forgeChatMemory.js");
    const { wantsDirectWebSearch, wantsWebSearch } = require("../dist-electron/webSearch.js");
    for (const question of [
      "what is my name?",
      "who am i?",
      "what is my game called?",
      "what do you remember about me?",
      "what do you know about my name?",
      "what is my favourite colour?",
      "do you remember my game?",
    ]) {
      assert.equal(memory.isForgeChatMemoryQuestion(question), true, question);
      assert.equal(memory.isForgeChatLocalQuestion(question), true, question);
    }
    for (const question of [
      "what does zzzqx mean?",
      "what is the meaning of zzzqx?",
      "define serendipity",
      "what is skibidi?",
      "what's zzzqx?",
      "what is rizz supposed to mean?",
      "explain ephemeral",
      "ocean",
    ]) {
      assert.equal(memory.isForgeChatLocalQuestion(question), true, question);
    }
    for (const question of ["what does zzzqx mean?", "what is skibidi?", "what is serendipity?", "what is the meaning of zzzqx?"]) {
      assert.equal(wantsWebSearch(question), true, `wantsWebSearch alone would send this to the direct web branch: ${question}`);
    }
    for (const question of [
      "what do you know about Roblox?",
      "what is the capital of France?",
      "how do I make a coin pickup?",
      "search the web for the latest Roblox news",
      "who won the 1998 world cup",
    ]) {
      assert.equal(memory.isForgeChatMemoryQuestion(question), false, question);
      assert.equal(memory.isForgeChatLocalQuestion(question), false, question);
    }
    assert.equal(wantsWebSearch("what is the capital of France?"), true, "general web questions still want StudioForge Search");
    assert.equal(wantsDirectWebSearch("what is the capital of France?"), false, "a static capital question reaches Forge V1.0 local knowledge first");
    assert.equal(wantsDirectWebSearch("look up the capital of France"), true, "an explicit lookup keeps the direct search branch");
    assert.equal(wantsDirectWebSearch("latest Roblox news"), true, "live news keeps the direct search branch");
    assert.equal(memory.forgeChatLookupWord("what is skibidi?"), "skibidi");
    assert.equal(memory.forgeChatLookupWord("what's zzzqx?"), "zzzqx");
    assert.equal(memory.forgeChatLookupWord("what is rizz supposed to mean?"), "rizz");
    assert.equal(memory.forgeChatLookupWord("what do you know about Roblox?"), "");
  } finally {
    restoreLocalAppData(root, old);
  }
});

test("a re-taught word replaces its old meaning, and word facts never crowd out personal facts", () => {
  const root = tempRoot("slots");
  const old = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const memory = require("../dist-electron/forgeChatMemory.js");
    memory.handleForgeChatMemoryCommand("my name is Alex");
    memory.handleForgeChatMemoryCommand("my game is called Blox Hunt");
    memory.handleForgeChatMemoryCommand("zzzqx means hello");
    const again = memory.handleForgeChatMemoryCommand("no, zzzqx means goodbye");
    assert.equal(again.action, "teach-word");
    let facts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.deepEqual(facts.filter((fact) => /zzzqx/.test(fact)), ['The word "zzzqx" means: goodbye.'], "one slot per word");
    const letters = "abcdefghijklmnop";
    for (let i = 0; i < letters.length; i += 1) {
      const taught = memory.handleForgeChatMemoryCommand(`word${letters[i]}zz means a made-up meaning number ${i} with extra words`);
      assert.equal(taught.action, "teach-word");
    }
    const block = memory.forgeChatMemoryBlock(700);
    assert.match(block, /- Your name is Alex\./);
    assert.match(block, /- Your game is called Blox Hunt\./);
    const personalIndex = block.indexOf("Your game is called Blox Hunt.");
    const wordIndex = block.indexOf('The word "');
    assert.ok(personalIndex >= 0 && (wordIndex < 0 || personalIndex < wordIndex), "personal facts come before word facts");
    assert.match(memory.forgeChatMemoryBlock(), /- The word "word[a-p]zz" means:/, "newest word facts still reach the full block");
    // delete/remove is only a memory command when it names a fact or the memory.
    for (const task of ["remove that part", "delete the old script", "remove the GUI from the screen", "remove my saved game", "delete it"]) {
      assert.equal(memory.handleForgeChatMemoryCommand(task), null, task);
    }
    const deleteFact = memory.handleForgeChatMemoryCommand("delete that fact about my game");
    assert.equal(deleteFact.action, "forget");
    assert.match(deleteFact.reply, /removed 1 saved fact/);
    facts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.ok(!facts.includes("Your game is called Blox Hunt."));
    const removeFromMemory = memory.handleForgeChatMemoryCommand("remove zzzqx from your memory");
    assert.equal(removeFromMemory.action, "forget");
    assert.ok(!memory.readForgeChatMemory().some((fact) => /zzzqx/.test(fact.text)));
  } finally {
    restoreLocalAppData(root, old);
  }
});

test("the chat teacher can add a grounded memory fact during teacher refinement", async () => {
  const root = tempRoot("teacher");
  const old = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const mock = {
    app: { getPath: (name) => (name === "temp" ? os.tmpdir() : root), getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
    shell: { openPath: async () => "" },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  const file = require.resolve("../dist-electron/forgeChatTraining.js");
  delete require.cache[file];
  try {
    const trainer = require(file);
    const memory = require("../dist-electron/forgeChatMemory.js");
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Test Teacher",
      kind: "planning",
      title: "Space game",
      answer: "Build the space game core loop first: spawn, objective, laser sword reward and restart.",
      tags: ["space"],
      memory: ["You are building a space game with laser swords.", "You own a cat."],
    }), "Test Teacher");
    trainer.rememberForgeChatTurn(
      "I am building a space game with laser swords",
      "Build the space game core loop first: spawn, objective, laser sword reward and restart.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const facts = memory.readForgeChatMemory().map((fact) => fact.text);
    assert.ok(facts.some((fact) => /space game with laser swords/i.test(fact)), facts.join(" | "));
    assert.ok(!facts.some((fact) => /\bcat\b/i.test(fact)), "a teacher fact with no words from the user's message is dropped");
  } finally {
    try {
      require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null);
    } catch {
      // The module may not have loaded.
    }
    Module._load = load;
    restoreLocalAppData(root, old);
  }
});
