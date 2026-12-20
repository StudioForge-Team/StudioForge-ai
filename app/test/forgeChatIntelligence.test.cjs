const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  buildForgeChatIndex,
  forgeChatConversationContext,
  forgeChatLessonQuestion,
  forgeChatMemoryBlock,
  searchForgeChatIndex,
} = require("../dist-electron/forgeChatCorpus.js");
const { canLearnChatReply, forgeChatReplyRepairPrompt, forgeChatWantsCode, reviewForgeChatReply, shouldRepairChatReply } = require("../dist-electron/forgeChatReply.js");
const {
  CHAT_VOICE,
  CODING_VOICE,
  FORGE_CHAT_VOICE,
  LOGIC_VOICE,
} = require("../dist-electron/forgeChat.js");
const { estimateTokens, fitBudgetTokens, fitConversation } = require("../dist-electron/contextWindow.js");
const zlib = require("node:zlib");
const { autoTrainingPacks, trainingIndexLines } = require("../dist-electron/training.js");

function lesson(id, title, text, tags) {
  return {
    id,
    kind: "coding",
    title,
    text,
    source: "Chat lesson",
    tags: ["chat", "learned", "coding", ...tags],
  };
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

test("a short follow-up borrows its subject from recent chat context", () => {
  const index = buildForgeChatIndex([
    lesson("stamina", "Sprint stamina bar", "A sprint stamina bar drains while the player runs and refills after a short rest.", ["sprint", "stamina", "bar", "running"]),
    lesson("shop", "Mobile shop button", "A mobile shop button opens the store UI on phones and tablets.", ["shop", "mobile", "button"]),
  ]);
  const staminaContext = "How do I make a sprint stamina bar that drains while running?";
  assert.deepEqual(searchForgeChatIndex(index, "fix it", 3), [], "without context the follow-up has no subject match");
  const hits = searchForgeChatIndex(index, "fix it", 3, staminaContext);
  assert.ok(hits.length > 0, "context finds the earlier subject");
  assert.equal(hits[0].id, "stamina");
  // A concrete subject in a short request must still win over older context.
  assert.equal(searchForgeChatIndex(index, "make it mobile", 3, staminaContext)[0]?.id, "shop");
  assert.equal(searchForgeChatIndex(index, "make it mobile", 3)[0]?.id, "shop");
  assert.equal(searchForgeChatIndex(index, "make a shop", 3, staminaContext)[0]?.id, "shop");
  // A self-contained request with no matching lesson must not return a context-only lesson.
  assert.deepEqual(searchForgeChatIndex(index, "save coins", 3, staminaContext), []);
});

test("conversation context keeps recent user turns and the latest reply but not the current request", () => {
  const messages = [
    { role: "user", content: "Make a sprint stamina bar." },
    { role: "assistant", content: "Use a server Script with a stamina value and a client bar." },
    { role: "user", content: "Add a cooldown to the shop." },
    { role: "assistant", content: "The shop now checks the price on the server." },
    { role: "user", content: "Use the same style on the bar." },
  ];
  const context = forgeChatConversationContext(messages, "Use the same style on the bar.");
  assert.match(context, /sprint stamina bar/);
  assert.match(context, /shop now checks the price/);
  assert.doesNotMatch(context, /Use the same style on the bar/);

  const longUser = `user turn ${"a".repeat(700)}`;
  const clipped = forgeChatConversationContext([
    { role: "user", content: longUser },
    { role: "assistant", content: "First answer." },
    { role: "user", content: `second turn ${"b".repeat(700)}` },
    { role: "assistant", content: `LATESTASSISTANT ${"c".repeat(500)}` },
    { role: "user", content: "now follow up" },
  ], "now follow up");
  assert.ok(clipped.length <= 1_400);
  assert.match(clipped, /LATESTASSISTANT/, "the newest reply is never clipped away by long user turns");
});

test("the knowledge block searches with chat context for a follow-up", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-followup-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    trainer.rememberForgeChatTurn(
      "How do I make a sprint stamina bar?",
      "Use a server Script that drains stamina while the player runs, and a client bar that shows the value.",
    );
    trainer.rememberForgeChatTurn(
      "How do I make a shop button?",
      "Use a server Script to check the price and a shop ScreenGui button that sends the request.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(trainer.forgeChatKnowledgeBlock("fix it", 8_000), "", "no context and no matching words gives no block");
    const block = trainer.forgeChatKnowledgeBlock(
      "fix it",
      8_000,
      "How do I make a sprint stamina bar that drains while running?",
    );
    assert.match(block, /stamina bar/i);
    assert.match(block, /local lessons/i);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("short greetings and thanks become speech lessons the local model can recall", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-smalltalk-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const first = trainer.rememberForgeChatTurn("hey", "Hey! What are we building today?");
    assert.equal(first?.chatLessons, 1);
    assert.equal(first?.speech, 1, "a short greeting is kept as a speech lesson");
    const second = trainer.rememberForgeChatTurn(
      "How do I save coins? Follow-up: thanks, that fixed it",
      "Good to hear. The server owns the check now.",
    );
    assert.equal(second?.speech, 2, "a short thanks after a coding turn is speech too");
    trainer.flushForgeChatLearning();
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.speech, 2);
    const block = trainer.forgeChatKnowledgeBlock("hello", 8_000);
    assert.match(block, /What are we building today/i);
    assert.match(block, /For voice lessons/);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("long-chat memory uses related words, phrases and an earlier-request digest", () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: index === 0
      ? "Please build a small shop for players in my game."
      : index === 1
        ? "The shop accepts cash and the blue keycard opens the west vault. Keep the purchase check on the server."
        : `Short turn ${index} with a little context.`,
  }));
  const block = forgeChatMemoryBlock(messages, "where do I spend money?");
  assert.match(block, /Earlier chat memory/);
  assert.match(block, /shop accepts cash/);
  assert.match(block, /Earlier requests in this chat:/);
  assert.match(block, /Please build a small shop/);
  assert.match(block, /Forge:/);

  const digestOnly = forgeChatMemoryBlock(messages, "launch a rocket into orbit");
  assert.match(digestOnly, /Earlier requests in this chat:/);
  assert.match(digestOnly, /small shop/);

  const longChat = [
    { role: "user", content: "Build a blue keycard vault shop with saved coins for my game." },
    { role: "assistant", content: "Start with the server-owned vault and save." },
    ...Array.from({ length: 16 }, (_, index) => ({
      role: index % 2 === 0 ? "assistant" : "user",
      content: index % 2 === 0
        ? `Assistant reply number ${index} with a short note.`
        : `User request number ${index} about the shop UI and buttons.`,
    })),
  ];
  const longBlock = forgeChatMemoryBlock(longChat, "how do I optimize lag?");
  assert.match(longBlock, /blue keycard vault shop/, "the opening goal stays in a long-chat digest");
});

test("Luau code in a reply gets safe repairs without touching prose", () => {
  const reply = [
    "Put this in a LocalScript in StarterPlayerScripts.",
    "",
    "```lua",
    "local button = script.Parent",
    "button.Activated:connect(function()",
    "    wait(1)",
    '    print("clicked" ~= nil)',
    "end)",
    "```",
    "",
    "Test one click.",
  ].join("\n");
  const check = reviewForgeChatReply(reply);
  assert.deepEqual(check.errors, []);
  assert.ok(check.fixes.length >= 2, `expected fixes, got ${JSON.stringify(check.fixes)}`);
  assert.match(check.text, /button\.Activated:Connect\(function\(\)/);
  assert.match(check.text, /task\.wait\(1\)/);
  assert.match(check.text, /Put this in a LocalScript/);
  assert.match(check.text, /Test one click\./);
});

test("quoted old or broken code is not rewritten, but a labeled fixed block is checked", () => {
  const oldLine = [
    "The bug is in this old line, so change :connect to :Connect:",
    "",
    "```lua",
    "local button = script.Parent",
    "button.Activated:connect(function()",
    "    wait(1)",
    "end)",
    "```",
  ].join("\n");
  const oldCheck = reviewForgeChatReply(oldLine);
  assert.equal(oldCheck.text, oldLine);
  assert.deepEqual(oldCheck.fixes, []);
  assert.deepEqual(oldCheck.errors, []);

  const missingEnd = [
    "The server excerpt below is missing an end:",
    "",
    "```lua",
    'local Players = game:GetService("Players")',
    "Players.PlayerAdded:Connect(function(player)",
    "    print(player.Name)",
    "```",
  ].join("\n");
  const missingCheck = reviewForgeChatReply(missingEnd);
  assert.equal(missingCheck.text, missingEnd);
  assert.deepEqual(missingCheck.errors, []);

  const fixed = [
    "Here is the fixed version:",
    "",
    "```lua",
    "local button = script.Parent",
    "button.Activated:connect(function()",
    "    wait(1)",
    "end)",
    "```",
  ].join("\n");
  const fixedCheck = reviewForgeChatReply(fixed);
  assert.match(fixedCheck.text, /button\.Activated:Connect\(function\(\)/);
  assert.match(fixedCheck.text, /task\.wait\(1\)/);
});

test("a fake Roblox API in a comment or string is not a code error", () => {
  const commented = [
    "```lua",
    "-- Never use Players.ScriptContent or StarterPlayer.StarterScript",
    "local label = \".ScriptContent\"",
    "print(label)",
    "```",
  ].join("\n");
  const commentCheck = reviewForgeChatReply(commented);
  assert.ok(!commentCheck.errors.some((error) => /not a real Roblox API/.test(error)), commentCheck.errors.join("\n"));

  const real = [
    "```lua",
    "local source = game.StarterPlayer.StarterScript.ScriptContent",
    "print(source)",
    "```",
  ].join("\n");
  const realCheck = reviewForgeChatReply(real);
  assert.ok(realCheck.errors.some((error) => /not a real Roblox API/.test(error)), realCheck.errors.join("\n"));
});

test("the reply check finds client-only code on a server and data work on a client", () => {
  const serverReply = [
    "Server Script in ServerScriptService:",
    "",
    "```lua",
    'local Players = game:GetService("Players")',
    "local function greet(player)",
    "    print(Players.LocalPlayer.Name, player.Name)",
    "end",
    "```",
  ].join("\n");
  const server = reviewForgeChatReply(serverReply);
  assert.ok(server.errors.some((error) => /LocalPlayer is nil on the server/.test(error)), server.errors.join("\n"));

  const clientReply = [
    "LocalScript in StarterPlayerScripts:",
    "",
    "```lua",
    'local DataStoreService = game:GetService("DataStoreService")',
    'local store = DataStoreService:GetDataStore("Coins")',
    "print(store)",
    "```",
  ].join("\n");
  const client = reviewForgeChatReply(clientReply);
  assert.ok(client.errors.some((error) => /does not work in a LocalScript/.test(error)), client.errors.join("\n"));
});

test("complete reply code also gets the higher-level Roblox review", () => {
  const check = (prose, code) => reviewForgeChatReply(`${prose}\n\n\`\`\`lua\n${code}\n\`\`\``);
  const data = check(
    "Server Script in ServerScriptService:",
    'local DataStoreService = game:GetService("DataStoreService")\nlocal store = DataStoreService:GetDataStore("Coins")\nstore:SetAsync("key", 10)',
  );
  assert.ok(data.errors.some((error) => /DataStore work is not inside pcall/.test(error)), data.errors.join("\n"));

  const touched = check(
    "Server Script in ServerScriptService:",
    'local part = workspace.Coin\npart.Touched:Connect(function(hit)\n    local player = game.Players:GetPlayerFromCharacter(hit.Parent)\n    if not player then return end\n    player.leaderstats.Coins.Value += 10\nend)',
  );
  assert.ok(touched.errors.some((error) => /Touched handler grants value without a cooldown/.test(error)), touched.errors.join("\n"));

  const missing = check(
    "Server Script in ServerScriptService:",
    "local function run()\n    return missingHelper()\nend\nrun()",
  );
  assert.ok(missing.errors.some((error) => /missingHelper is called here but is never defined/.test(error)), missing.errors.join("\n"));

  const placeholder = check(
    "Server Script in ServerScriptService:",
    'local function start()\n    -- TODO: add the save\n    print("start")\nend\nstart()',
  );
  assert.ok(placeholder.errors.some((error) => /TODO or placeholder/.test(error)), placeholder.errors.join("\n"));

  const clientAmount = check(
    "Server Script in ServerScriptService:",
    'local remote = game:GetService("ReplicatedStorage"):FindFirstChild("Buy")\nremote.OnServerEvent:Connect(function(player, amount)\n    player.leaderstats.Coins.Value += amount\nend)',
  );
  assert.ok(clientAmount.errors.some((error) => /client-supplied amount/.test(error)), clientAmount.errors.join("\n"));

  const loop = check(
    "Server Script in ServerScriptService:",
    'while true do\n    print("server tick every frame")\nend',
  );
  assert.ok(loop.errors.some((error) => /infinite loop has no yield/.test(error)), loop.errors.join("\n"));

  const gui = check(
    "LocalScript in StarterPlayerScripts:",
    'local gui = Instance.new("ScreenGui")\ngui.Parent = script.Parent\nprint(gui.Name)',
  );
  assert.ok(gui.errors.some((error) => /ScreenGui is created without a PlayerGui parent/.test(error)), gui.errors.join("\n"));

  const good = check(
    "LocalScript in StarterPlayerScripts:",
    'local Players = game:GetService("Players")\nlocal player = Players.LocalPlayer\nlocal gui = Instance.new("ScreenGui")\ngui.Parent = player:WaitForChild("PlayerGui")\nprint(gui.Name)',
  );
  assert.deepEqual(good.errors, []);
});

test("comments do not change script-side inference and lowercase remote calls are repaired", () => {
  const commented = [
    "LocalScript in StarterPlayerScripts:",
    "",
    "```lua",
    "-- The server will FireClient back with the result.",
    'local Players = game:GetService("Players")',
    "local player = Players.LocalPlayer",
    "print(player.Name)",
    "```",
  ].join("\n");
  const commentCheck = reviewForgeChatReply(commented);
  assert.deepEqual(commentCheck.errors, []);

  const lower = [
    "```lua",
    'local remote = game:GetService("ReplicatedStorage"):FindFirstChild("Buy")',
    "remote:fireserver(10)",
    'print("sent")',
    "```",
  ].join("\n");
  const lowerCheck = reviewForgeChatReply(lower);
  assert.match(lowerCheck.text, /:FireServer\(10\)/);
  assert.ok(lowerCheck.fixes.some((fix) => /fireserver\(\) changed to :FireServer\(\)/i.test(fix)), lowerCheck.fixes.join("\n"));
  assert.deepEqual(lowerCheck.errors, []);
});

test("quoted current or existing code is skipped, while an explicit fix hint still checks the block", () => {
  const guiCode = 'local gui = Instance.new("ScreenGui")\ngui.Parent = script.Parent\nprint(gui.Name)';
  for (const label of ["LocalScript in StarterPlayerScripts. Current code:", "Here is the existing version:"]) {
    const reply = `${label}\n\n\`\`\`lua\n${guiCode}\n\`\`\``;
    const check = reviewForgeChatReply(reply);
    assert.equal(check.text, reply, label);
    assert.deepEqual(check.errors, [], label);
  }
  const hint = [
    "Use Activated instead of MouseButton1Click on this LocalScript:",
    "",
    "```lua",
    'local button = script.Parent:FindFirstChildOfClass("TextButton")',
    "button.MouseButton1Click:Connect(function()",
    '    print("clicked")',
    "end)",
    "```",
  ].join("\n");
  const hintCheck = reviewForgeChatReply(hint);
  assert.ok(hintCheck.errors.some((error) => /misses touch and gamepad/.test(error)), hintCheck.errors.join("\n"));
});

test("remote calls without a label infer the correct script side", () => {
  const fireServer = [
    "```lua",
    'local remote = game:GetService("ReplicatedStorage"):FindFirstChild("Buy")',
    "remote:FireServer(10)",
    'print("sent")',
    "```",
  ].join("\n");
  const client = reviewForgeChatReply(fireServer);
  assert.deepEqual(client.errors, []);

  const fireClient = [
    "```lua",
    'local remote = game:GetService("ReplicatedStorage"):FindFirstChild("Buy")',
    "remote:FireClient(player, 10)",
    'print("sent")',
    "```",
  ].join("\n");
  const server = reviewForgeChatReply(fireClient);
  assert.deepEqual(server.errors, []);
});

test("client code without a label is inferred as a client, and non-Luau blocks stay untouched", () => {
  const clientReply = [
    "```lua",
    'local player = game:GetService("Players").LocalPlayer',
    "print(player.Name)",
    "```",
  ].join("\n");
  const client = reviewForgeChatReply(clientReply);
  assert.deepEqual(client.errors, []);
  assert.equal(client.text, clientReply);

  const pythonReply = [
    "```python",
    "def wait(seconds):",
    "    return seconds != 0",
    "```",
  ].join("\n");
  const python = reviewForgeChatReply(pythonReply);
  assert.deepEqual(python.fixes, []);
  assert.deepEqual(python.errors, []);
  assert.equal(python.text, pythonReply);
});

test("an unclosed fence is reported and the repair prompt asks for a complete answer", () => {
  const reply = "```lua\nlocal x = 1\n";
  const check = reviewForgeChatReply(reply);
  assert.ok(check.errors.some((error) => /code fence is not closed/i.test(error)));
  const prompt = forgeChatReplyRepairPrompt(check);
  assert.match(prompt, /Problems found/);
  assert.match(prompt, /code fence is not closed/i);
  assert.match(prompt, /Return the full corrected reply/);
  assert.match(prompt, /Do not mention this check/);
});

test("a snippet with an ellipsis is treated as a fragment, not a broken script", () => {
  const reply = "```lua\n-- ...\nlocal part = game.Workspace.Part\nlocal x = 1\n```";
  const check = reviewForgeChatReply(reply);
  assert.deepEqual(check.errors, []);
  assert.match(check.text, /workspace\.Part/, "safe fixes still apply to a fragment");
  assert.ok(check.fixes.some((fix) => /Workspace/.test(fix)));
});

test("debugging and code review playbooks attach to the right requests", () => {
  const index = trainingIndexLines();
  assert.match(index, /sf-debug/);
  assert.match(index, /sf-review/);

  const debugPacks = autoTrainingPacks("My script has an error in the console: attempt to index nil");
  assert.equal(debugPacks[0]?.name, "sf-debug");
  assert.match(debugPacks[0].body, /attempt to index nil/);

  const reviewPacks = autoTrainingPacks("Review my DataStore code for bugs and data loss");
  assert.ok(reviewPacks.some((pack) => pack.name === "sf-review"), reviewPacks.map((pack) => pack.name).join(", "));
  const review = reviewPacks.find((pack) => pack.name === "sf-review");
  assert.match(review.body, /Critical \(data loss, exploit, broken loop\)/);

  const names = (text) => autoTrainingPacks(text).map((pack) => pack.name);
  assert.ok(names("Review this broken Luau code for bugs").includes("sf-review"));
  assert.ok(names("Refactor my sword script and review it").includes("sf-review"));
  assert.ok(names("Fix the bug in my DataStore save code").includes("sf-debug"));

  const buildPacks = autoTrainingPacks("Build a complete round-based team arena minigame with a HUD and saved wins.");
  assert.equal(buildPacks[0]?.name, "sf-game-build", "full-game requests still lead with the game pack");
});

test("logic requests attach the game logic playbook", () => {
  assert.match(trainingIndexLines(), /sf-logic/);
  const names = (text) => autoTrainingPacks(text).map((pack) => pack.name);
  assert.ok(names("Write the server logic for a two-player round with a countdown and a winner").includes("sf-logic"));
  assert.ok(names("my round never restarts after the countdown").includes("sf-logic"));
  const debugPacks = autoTrainingPacks("Fix the logic bug in my round state machine");
  assert.equal(debugPacks[0]?.name, "sf-debug", "debug workflow stays first");
  assert.ok(debugPacks.some((pack) => pack.name === "sf-logic"));
  assert.ok(!names("Make a round table prop in the lobby").includes("sf-logic"), "a prop name is not a game round");
  const arenaPacks = autoTrainingPacks("Build a complete round-based team arena minigame with a HUD and saved wins.");
  assert.equal(arenaPacks[0]?.name, "sf-game-build");
  assert.ok(arenaPacks.some((pack) => pack.name === "sf-logic"), "round-based full games attach the logic playbook");
  const logic = autoTrainingPacks("Write the server logic for a two-player round with a countdown and a winner")
    .find((pack) => pack.name === "sf-logic");
  assert.match(logic.body, /Waiting -> Countdown -> Playing -> Results -> Waiting/);
  assert.match(logic.body, /The next round never starts/);
  assert.match(logic.body, /Exactly one winner/);
});

test("a reply whose end flag blocks its next-round call gets a repair issue", () => {
  const reply = [
    "Server Script in ServerScriptService:",
    "",
    "```lua",
    "local roundEnded = false",
    "local function startNext()",
    "    if roundEnded then return end",
    "    print(\"next round\")",
    "end",
    "function endRound()",
    "    roundEnded = true",
    "    startNext()",
    "end",
    "endRound()",
    "```",
  ].join("\n");
  const check = reviewForgeChatReply(reply, { codeExpected: true });
  assert.ok(check.errors.some((error) => /sets roundEnded = true and then calls startNext/.test(error)), check.errors.join("\n"));
});

test("memory trigger uses the same fit budget that trims the request", () => {
  const window = 16_384;
  const budget = fitBudgetTokens(window);
  assert.equal(budget, 8_192, "a 16K window keeps an 8K reply reserve");
  assert.equal(fitBudgetTokens(window, { extraTokens: 1_200 }), budget - 1_200);
  const convo = [
    { role: "system", content: "s".repeat(7_000) },
    ...Array.from({ length: 50 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `Turn ${index} ${"x".repeat(480)}`,
    })),
  ];
  const tokens = estimateTokens(convo);
  assert.ok(tokens > budget && tokens < window, `expected an 8K-16K request, got ${tokens} tokens`);
  // The old trigger compared raw history with the 16K window and stayed false here, even though
  // fitConversation trims this exact request.
  assert.equal(tokens > fitBudgetTokens(window), true);
  const copy = convo.map((message) => ({ ...message }));
  assert.equal(fitConversation(copy, window), true, "the real fit trims this request");
});

test("the chat loop wires context, reply checks and one repair pass", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  assert.match(main, /forgeChatConversationContext\(messages,/);
  assert.doesNotMatch(main, /const forgeConversationContext = forgeTurn/);
  assert.match(main, /reviewForgeChatReply\(assistantText, \{/);
  assert.match(main, /codeExpected: !wroteThisTurn && !changedThisTurn/);
  assert.match(main, /forgeChatReplyRepairPrompt\(replyCheck\)/);
  assert.match(main, /shouldRepairChatReply\(replyCheck, replyRepairRounds\)/);
  assert.match(main, /writeWarningShown = true/);
  assert.match(main, /!writeWarningShown && !result\.truncated && assistantText/);
  assert.doesNotMatch(main, /!writeWarningShown && forgeTurn/);
  assert.match(main, /replyCheckOk = canLearnChatReply\(replyCheck\)/);
  assert.match(main, /&& replyCheckOk/);
  assert.match(main, /The code check found an issue/);
  assert.doesNotMatch(main, /Forge V1\.0 found an issue/);
  const badReply = { errors: ["Line 1: missing end"], fixes: [] };
  const cleanReply = { errors: [], fixes: [] };
  assert.equal(shouldRepairChatReply(badReply, 0), true);
  assert.equal(shouldRepairChatReply(badReply, 1), false, "one repair pass per turn");
  assert.equal(shouldRepairChatReply(cleanReply, 0), false);
  assert.equal(canLearnChatReply(cleanReply), true);
  assert.equal(canLearnChatReply(badReply), false, "a reply with a code defect is not learned");
  assert.doesNotMatch(main, /forgeKnowledgeBudgetChars\(|forgeMemoryBudgetChars\(/);
  assert.match(main, /const forgeProfile = isForgeProvider\(s\.providerId\);/);
  assert.match(main, /buildForgePromptBlocks\(\{\s*forge: forgeProfile,/);
  assert.match(main, /content: `\$\{systemHead\}\$\{memoryGuidance\}\$\{systemTail\}`/);
  assert.match(main, /sampling: o\.sampling && forgeTurn \? FORGE_CHAT_SAMPLING : undefined/);
  assert.match(main, /ensureLocalForgeEngine/);
  assert.match(main, /if \(isForgeProvider\(s\.providerId\)\) \{\s+s = resolveForgeChatSettings\(s\);/);
  assert.match(main, /FORGE_TRANSPORT\.contextWindow/);
  assert.match(main, /const chatVoice = `\\n\\n\$\{CHAT_VOICE\}\\n\\n\$\{CODING_VOICE\}\\n\\n\$\{LOGIC_VOICE\}\\n\\n\$\{FORGE_CHAT_VOICE\}`;/);
  assert.match(main, /forgeChatLessonQuestion\(/);
  assert.match(CODING_VOICE, /give working code, not only steps/);
  assert.match(CODING_VOICE, /complete fenced/);
  assert.match(CODING_VOICE, /When Studio is connected and the user asks for a change or game, build it in Studio with tools now/);
  assert.match(CODING_VOICE, /Do not answer with steps, a plan or code alone/);
  assert.match(CODING_VOICE, /one server owner/);
  assert.match(CODING_VOICE, /BindToClose/);
  assert.match(CODING_VOICE, /per-player debounce/);
  assert.match(CODING_VOICE, /Verify: every helper exists/);
  assert.match(CODING_VOICE, /For a bug report/);
  assert.match(CODING_VOICE, /For a review/);
  assert.match(CODING_VOICE, /End a code answer with a short test/);
  assert.ok(CODING_VOICE.length <= 1300, `the shared coding standards stay compact, got ${CODING_VOICE.length} characters`);
  assert.match(LOGIC_VOICE, /Use one phase value, not separate booleans/);
  assert.match(LOGIC_VOICE, /Countdown starts Playing; it does not end the round/);
  assert.match(LOGIC_VOICE, /Never set an end flag true/);
  assert.match(LOGIC_VOICE, /Make rewards idempotent/);
  assert.match(LOGIC_VOICE, /Trace one full run before sending/);
  assert.ok(LOGIC_VOICE.length <= 1150, `the shared logic rules stay compact, got ${LOGIC_VOICE.length} characters`);
  assert.match(FORGE_CHAT_VOICE, /short follow-up/);
  assert.match(FORGE_CHAT_VOICE, /Reference examples/);
  assert.match(CHAT_VOICE, /Match the user's language, tone and message length/);
  assert.match(CHAT_VOICE, /greeting, thanks or casual question/);
  assert.match(CHAT_VOICE, /Voice examples:/);
  assert.ok(CHAT_VOICE.length <= 1200, `the shared voice stays compact for the request, got ${CHAT_VOICE.length} characters`);
  assert.ok(
    main.includes("const chatVoice = `\\n\\n${CHAT_VOICE}\\n\\n${CODING_VOICE}\\n\\n${LOGIC_VOICE}\\n\\n${FORGE_CHAT_VOICE}`;"),
    "every chat model gets the shared voice, coding standards, logic rules and Forge answer rules",
  );
});

test("a coding request gets one more chance when the reply has no code, unfenced code or an unfinished part", () => {
  const proseOnly = "To make a kill brick, create a Part, set its color, and connect Touched to reduce health. Test it with two touches.";
  assert.deepEqual(reviewForgeChatReply(proseOnly).errors, [], "without a coding request the same prose is fine");
  const checked = reviewForgeChatReply(proseOnly, { request: "how do I make a kill brick", codeExpected: true });
  assert.ok(checked.errors.some((error) => /no fenced Luau code block/.test(error)), checked.errors.join("\n"));
  const followUpContext = forgeChatConversationContext([
    { role: "user", content: "How do I make a coin that gives 10 coins on touch?" },
  ], "fix it");
  const followUp = reviewForgeChatReply(proseOnly, { request: "fix it", context: followUpContext, codeExpected: true });
  assert.ok(followUp.errors.some((error) => /no fenced Luau code block/.test(error)), "a short follow-up keeps its coding subject for every provider");
  assert.deepEqual(
    reviewForgeChatReply(proseOnly, { request: "how do I make a kill brick", codeExpected: false }).errors,
    [],
    "a turn that already built in Studio does not need a code block in its summary",
  );

  assert.equal(forgeChatWantsCode("how do I make a kill brick"), true);
  assert.equal(forgeChatWantsCode("fix my DataStore script"), true);
  assert.equal(forgeChatWantsCode("the shop button charges me twice"), true);
  assert.equal(forgeChatWantsCode("my script has an error in the console"), true);
  assert.equal(forgeChatWantsCode("fix it", "Use a server Script with a stamina bar and task.wait."), true);
  assert.equal(forgeChatWantsCode("plan a round based pvp loop"), false);
  assert.equal(forgeChatWantsCode("review my DataStore code for bugs"), false);
  assert.equal(forgeChatWantsCode("explain how RemoteEvents work"), false);
  assert.equal(forgeChatWantsCode("mobile game is laggy"), false);
  assert.equal(forgeChatWantsCode("design an obby for new players"), false);
  assert.equal(forgeChatWantsCode("fix it"), false, "a follow-up with no context has no subject yet");
  assert.equal(forgeChatWantsCode("my pet does not follow me"), true);
  assert.equal(forgeChatWantsCode("a gamepass doesn't stay owned"), true);
  assert.equal(forgeChatWantsCode("my map doesn't look good"), false);
  assert.equal(forgeChatWantsCode("how do I make a sprint bar"), true);
  assert.equal(forgeChatWantsCode("how do I make the jump higher"), true);
  assert.equal(forgeChatWantsCode("how do I save player progress"), true);
  assert.equal(forgeChatWantsCode("what is wrong with my script"), true);
  assert.equal(forgeChatWantsCode("a red block hurts players when they step on it"), true);
  assert.equal(forgeChatWantsCode("what is a RemoteEvent"), false);

  const unfenced = "Put this in a LocalScript:\nlocal Players = game:GetService(\"Players\")\nlocal player = Players.LocalPlayer\nprint(player.Name)";
  const fenceCheck = reviewForgeChatReply(unfenced, { request: "how do I get the local player", codeExpected: true });
  assert.ok(fenceCheck.errors.some((error) => /outside a code fence/.test(error)), fenceCheck.errors.join("\n"));

  const unfinished = [
    "Server Script in ServerScriptService:",
    "",
    "```lua",
    'local part = Instance.new("Part")',
    'part.Name = "Coin"',
    "print(part.Name)",
    "```",
    "",
    "Now add the client LocalScript.",
  ].join("\n");
  const stopCheck = reviewForgeChatReply(unfinished, { request: "how do I make a coin pickup", codeExpected: true });
  assert.ok(stopCheck.errors.some((error) => /promises a client or server script/.test(error)), stopCheck.errors.join("\n"));
  const colonEnd = reviewForgeChatReply("Use this LocalScript in StarterPlayerScripts:", { request: "how do I make a button", codeExpected: true });
  assert.ok(colonEnd.errors.some((error) => /stops after a colon|no fenced Luau/.test(error)), colonEnd.errors.join("\n"));

  const finished = [
    "Server Script in ServerScriptService:",
    "",
    "```lua",
    'local part = Instance.new("Part")',
    'part.Name = "Coin"',
    "part.Anchored = true",
    "print(part.Name)",
    "```",
    "",
    "Then put the server Script in ServerScriptService and test it.",
  ].join("\n");
  const finishedCheck = reviewForgeChatReply(finished, { request: "how do I make a coin pickup", codeExpected: true });
  assert.equal(finishedCheck.errors.some((error) => /promises a client or server script/.test(error)), false, finishedCheck.errors.join("\n"));
  const placed = finished.replace("Then put the server Script in ServerScriptService and test it.", "Next, create the server Script in ServerScriptService.");
  assert.equal(
    reviewForgeChatReply(placed, { request: "how do I make a coin pickup", codeExpected: true }).errors.some((error) => /promises a client or server script/.test(error)),
    false,
    "a closing placement sentence is not an unfinished promise",
  );

  const complete = "LocalScript in StarterPlayerScripts:\n\n```lua\nlocal button = script.Parent\nbutton.Activated:Connect(function()\n    print(\"clicked\")\nend)\n```\n\nTest it by clicking the button once.";
  assert.deepEqual(reviewForgeChatReply(complete, { request: "how do I make a button", codeExpected: true }).errors, []);

  const bareCode = [
    "```lua",
    'local part = Instance.new("Part")',
    'part.Name = "Coin"',
    "part.Anchored = true",
    "print(part.Name, part.Position)",
    "```",
  ].join("\n");
  const noPlace = reviewForgeChatReply(bareCode, { request: "how do I make a coin", codeExpected: true });
  assert.ok(noPlace.errors.some((error) => /which script type/.test(error)), noPlace.errors.join("\n"));
  assert.deepEqual(
    reviewForgeChatReply(bareCode, {
      request: "how do I make a coin",
      codeExpected: true,
      context: "Put this in a LocalScript in StarterPlayerScripts.",
    }).errors,
    [],
    "earlier placement in the chat still counts for a follow-up",
  );
});

test("a reply that names both sides uses the nearest script label for each block", () => {
  const reply = [
    "Create a server Script and a client LocalScript.",
    "",
    "Server Script in ServerScriptService:",
    "",
    "```lua",
    'local gui = Instance.new("ScreenGui")',
    'gui.Name = "Hud"',
    "print(gui.Name)",
    "```",
    "",
    "LocalScript in StarterPlayerScripts:",
    "",
    "```lua",
    'local gui = Instance.new("ScreenGui")',
    'gui.Name = "Hud"',
    "print(gui.Name)",
    "```",
  ].join("\n");
  const check = reviewForgeChatReply(reply);
  const screenGuiIssues = check.errors.filter((error) => /ScreenGui is created without a PlayerGui parent/.test(error));
  assert.equal(screenGuiIssues.some((error) => /Block 1/.test(error)), false, check.errors.join("\n"));
  assert.ok(screenGuiIssues.some((error) => /Block 2/.test(error)), check.errors.join("\n"));
});

test("Roblox method calls with a dot are repaired while user-defined dot helpers stay untouched", () => {
  const client = [
    "LocalScript in StarterPlayerScripts:",
    "",
    "```lua",
    'local Players = game.GetService("Players")',
    "local player = Players.LocalPlayer",
    'local remote = game:GetService("ReplicatedStorage"):WaitForChild("Buy")',
    "remote.FireServer(10)",
    "print(player.Name)",
    "```",
  ].join("\n");
  const check = reviewForgeChatReply(client);
  assert.match(check.text, /game:GetService\("Players"\)/);
  assert.match(check.text, /remote:FireServer\(10\)/);
  assert.ok(check.fixes.some((fix) => /\.FireServer\(\) changed to :FireServer\(\)/.test(fix)), check.fixes.join("\n"));
  assert.ok(!check.errors.some((error) => /GetService|FireServer/.test(error)), check.errors.join("\n"));

  const custom = [
    "```lua",
    "local M = {}",
    "function M.FireServer(msg)",
    "    print(msg)",
    "end",
    'M.FireServer("hi")',
    "```",
  ].join("\n");
  const customCheck = reviewForgeChatReply(custom);
  assert.equal(customCheck.text, custom, "a helper defined with a dot keeps its own call style");
  assert.deepEqual(customCheck.fixes, []);

  const table = [
    "```lua",
    "local tools = {",
    "    Destroy = function(part)",
    "        part:Destroy()",
    "    end,",
    "}",
    'local part = Instance.new("Part")',
    "tools.Destroy(part)",
    "```",
  ].join("\n");
  assert.equal(reviewForgeChatReply(table).text, table, "a table field helper keeps its dot call");

  const method = [
    "```lua",
    "local M = {}",
    "function M.destroy(self)",
    "    print(self)",
    "end",
    "M.Destroy()",
    'local anim = Instance.new("Animation")',
    "anim.Play(anim, 2)",
    "anim.Play(2)",
    "```",
  ].join("\n");
  const methodCheck = reviewForgeChatReply(method);
  assert.match(methodCheck.text, /M\.Destroy\(\)/, "a helper defined with another case keeps its dot call");
  assert.match(methodCheck.text, /anim\.Play\(anim, 2\)/, "a dot call that already passes self stays");
  assert.match(methodCheck.text, /anim:Play\(2\)/, "a plain dot call becomes a colon call");

  const signal = [
    "```lua",
    "local Signal = require(script.Parent.Signal)",
    'Signal.Connect(function() print("go") end)',
    "```",
  ].join("\n");
  assert.equal(reviewForgeChatReply(signal).text, signal, "a required module table keeps its dot method");
});

test("a tween without Play and a client-supplied speed or damage value are caught", () => {
  const tween = reviewForgeChatReply([
    "LocalScript in StarterPlayerScripts:",
    "",
    "```lua",
    'local TweenService = game:GetService("TweenService")',
    'local part = workspace:WaitForChild("Door")',
    "local tween = TweenService:Create(part, TweenInfo.new(1), { Transparency = 1 })",
    "print(part.Name)",
    "```",
  ].join("\n"));
  assert.ok(tween.errors.some((error) => /:Play\(\) is never called/.test(error)), tween.errors.join("\n"));

  const helperTween = reviewForgeChatReply([
    "LocalScript in StarterPlayerScripts:",
    "",
    "```lua",
    'local TweenService = game:GetService("TweenService")',
    "local function makeTween(part)",
    "    return TweenService:Create(part, TweenInfo.new(1), { Transparency = 1 })",
    "end",
    "print(makeTween)",
    "```",
  ].join("\n"));
  assert.equal(helperTween.errors.some((error) => /:Play\(\) is never called/.test(error)), false, helperTween.errors.join("\n"));

  const playedTween = reviewForgeChatReply([
    "LocalScript in StarterPlayerScripts:",
    "",
    "```lua",
    'local TweenService = game:GetService("TweenService")',
    'local part = workspace:WaitForChild("Door")',
    "TweenService:Create(part, TweenInfo.new(1), { Transparency = 1 }):Play()",
    "print(part.Name)",
    "```",
  ].join("\n"));
  assert.equal(playedTween.errors.some((error) => /:Play\(\) is never called/.test(error)), false, playedTween.errors.join("\n"));

  const speed = reviewForgeChatReply([
    "Server Script in ServerScriptService:",
    "",
    "```lua",
    'local remote = game:GetService("ReplicatedStorage"):WaitForChild("Speed")',
    "remote.OnServerEvent:Connect(function(player, speed)",
    "    local humanoid = player.Character and player.Character:FindFirstChildOfClass(\"Humanoid\")",
    "    if not humanoid or typeof(speed) ~= \"number\" then return end",
    "    humanoid.WalkSpeed = speed",
    "end)",
    "```",
  ].join("\n"));
  assert.ok(speed.errors.some((error) => /client-supplied speed/.test(error)), speed.errors.join("\n"));
});

test("newer lessons rank higher and a follow-up question keeps its earlier subject", () => {
  const now = Date.now();
  const base = lesson("old", "Sprint stamina bar", "A sprint stamina bar drains while the player runs and refills after a short rest.", ["sprint", "stamina", "bar"]);
  const index = buildForgeChatIndex([
    { ...base, createdAt: now - 60 * 86_400_000 },
    { ...base, id: "fresh", createdAt: now },
  ]);
  assert.equal(searchForgeChatIndex(index, "sprint stamina bar", 2)[0]?.id, "fresh");

  assert.equal(forgeChatLessonQuestion("", "make a shop"), "make a shop");
  assert.equal(forgeChatLessonQuestion("How do I make a sprint bar?", "make a shop"), "make a shop");
  assert.equal(forgeChatLessonQuestion("How do I make a shop system?", "add more enemies"), "add more enemies");
  assert.equal(forgeChatLessonQuestion("How do I make a shop system?", "then add sounds"), "then add sounds");
  assert.equal(forgeChatLessonQuestion("How do I make a shop system?", "make a better sword"), "make a better sword");
  const follow = forgeChatLessonQuestion("How do I make a sprint bar?", "make it mobile");
  assert.match(follow, /sprint bar/);
  assert.match(follow, /Follow-up: make it mobile/);
  assert.ok(follow.length <= 300);
});

test("a learned lesson stores its creation time in the compact journal", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-created-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const trainer = await loadTrainer(root);
    const before = Date.now();
    trainer.rememberForgeChatTurn(
      "How do I make a sprint bar?",
      "Use a server Script that drains stamina while the player runs and a client bar that shows the value.",
    );
    trainer.flushForgeChatLearning();
    const file = path.join(root, "StudioForge", "forge", "chat-training", "corpus.jsonl.gz");
    const rows = zlib.gunzipSync(fs.readFileSync(file)).toString("utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows.length, 1);
    assert.ok(rows[0].at >= before && rows[0].at <= Date.now(), "the compact row keeps the creation time");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
